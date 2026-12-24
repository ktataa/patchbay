// Patchguard's file guard, in the VM's kernel (a BPF LSM program, built with the kernel: kernel/Dockerfile).
//
// What a profile hides or locks is decided here by identity (device and inode), whatever name or way reaches it. A guard
// on names alone could be walked around: Apple's file sharing ignores letter case and Unicode forms and Linux doesn't, so
// .ENV is another name for .env on the Mac, and .git/CONFIG for .git/config. The VM's first program fills the maps
// before the agent starts:
//   guarded: a file or folder hidden (never opened) or read only (never written, changed, renamed, deleted or linked);
//   dirs:    a folder whose content can't change (LOCKED: one the profile keeps read only);
//   patterns: the secret files the profile keeps out by name, at any depth (`.env`, `.env.*`, `*.pem`, `id_rsa`…), on
//            the shared folders only (`shares_dev`): never opened, renamed or linked. Names are compared in lower case,
//            `ſ` read as `s` and the Kelvin sign as `k`, as the Mac's disk reads them.
//
// No libbpf headers: the few kernel structures used are declared below, and their fields are found in the running
// kernel's own type information (BTF) when the program is loaded (preserve_access_index). Each hook's arguments are in
// the kernel's order, checked when the kernel is built (kernel/hooks.expected).

typedef unsigned char u8;
typedef unsigned int u32;
typedef unsigned long long u64;

#define SEC(name) __attribute__((section(name), used))
#define __uint(name, val) int (*name)[val]
#define __type(name, val) typeof(val) *name

enum { HIDDEN = 1, READ_ONLY = 2 };
enum { LOCKED = 1 };
enum { EPERM = 1, EACCES = 13, EROFS = 30 };
#define FMODE_WRITE 0x2
#define BPF_MAP_TYPE_HASH 1
#define BPF_MAP_TYPE_ARRAY 2
#define NAME_BUF 256
#define PATTERNS 16
#define PART 16

struct key { u64 dev; u64 ino; };
// `pre` then anything then `suf` (`exact`: `pre` alone, the whole name).
struct pattern { u8 used; u8 exact; u8 plen; u8 slen; char pre[PART]; char suf[PART]; };
// Room for every file the profile guards (a pnpm node_modules kept read only is tens of thousands): memory taken as
// entries come (BPF_F_NO_PREALLOC), not all at start.
#define BPF_F_NO_PREALLOC 1
struct {
	__uint(type, BPF_MAP_TYPE_HASH);
	__uint(max_entries, 1048576);
	__uint(map_flags, BPF_F_NO_PREALLOC);
	__type(key, struct key);
	__type(value, u8);
} guarded SEC(".maps");
struct {
	__uint(type, BPF_MAP_TYPE_HASH);
	__uint(max_entries, 65536);
	__uint(map_flags, BPF_F_NO_PREALLOC);
	__type(key, struct key);
	__type(value, u8);
} dirs SEC(".maps");

struct {
	__uint(type, BPF_MAP_TYPE_ARRAY);
	__uint(max_entries, PATTERNS);
	__type(key, u32);
	__type(value, struct pattern);
} patterns SEC(".maps");
struct {
	__uint(type, BPF_MAP_TYPE_ARRAY);
	__uint(max_entries, 1);
	__type(key, u32);
	__type(value, u64);
} shares_dev SEC(".maps");

static void *(*bpf_map_lookup_elem)(void *map, const void *key) = (void *)1;
static long (*bpf_probe_read_kernel_str)(void *dst, u32 size, const void *src) = (void *)115;
static long (*bpf_loop)(u32 nr_loops, void *callback_fn, void *callback_ctx, u64 flags) = (void *)181;

struct super_block { u32 s_dev; } __attribute__((preserve_access_index));
struct inode { unsigned long i_ino; struct super_block *i_sb; } __attribute__((preserve_access_index));
struct qstr { const unsigned char *name; } __attribute__((preserve_access_index));
struct dentry { struct inode *d_inode; struct qstr d_name; } __attribute__((preserve_access_index));
struct path { struct dentry *dentry; } __attribute__((preserve_access_index));
struct file { struct inode *f_inode; unsigned int f_mode; struct path f_path; } __attribute__((preserve_access_index));

static __attribute__((always_inline)) u8 lookup(void *map, struct inode *i)
{
	if (!i)
		return 0;
	struct key k = { .dev = i->i_sb->s_dev, .ino = i->i_ino };
	u8 *v = bpf_map_lookup_elem(map, &k);
	return v ? *v : 0;
}
static __attribute__((always_inline)) u8 rule(struct dentry *d) { return d ? lookup(&guarded, d->d_inode) : 0; }

// Making an entry in folder `dir`: refused in a LOCKED folder.
static __attribute__((always_inline)) int making(struct inode *dir) { return (lookup(&dirs, dir) & LOCKED) ? -EPERM : 0; }
// Taking an entry out of folder `dir` (deleting, renaming away): refused in a LOCKED folder.
static __attribute__((always_inline)) int taking(struct inode *dir) { return (lookup(&dirs, dir) & LOCKED) ? -EPERM : 0; }

static __attribute__((always_inline)) int matches(const char *n, u32 len, const struct pattern *p)
{
	u32 pl = p->plen, sl = p->slen;
	if (pl > PART || sl > PART || (p->exact ? len != pl : len < pl + sl))
		return 0;
#pragma clang loop unroll(full)
	for (u32 j = 0; j < PART; j++)
		if (j < pl && n[j] != p->pre[j])
			return 0;
#pragma clang loop unroll(full)
	for (u32 j = 0; j < PART; j++)
		if (j < sl && n[(len - sl + j) & (NAME_BUF - 1)] != p->suf[j])
			return 0;
	return 1;
}
// A name being read for the secret patterns, folded in place; then whether one matched.
struct scan { char n[NAME_BUF]; u32 w; u32 skip; u32 hit; };

// One byte of the name, as the Mac's disk compares names: lower case, `ſ` (C5 BF) as `s`, the Kelvin sign (E2 84 AA) as
// `k`. Written over the name itself (the folded name is never longer). Each step runs through bpf_loop, which the
// verifier checks once: a plain loop over 256 bytes would be checked path by path.
static long fold(u64 i, void *ctx)
{
	struct scan *s = ctx;
	u32 at = i & (NAME_BUF - 1);
	u8 c = s->n[at];
	if (!c)
		return 1;
	if (s->skip) {
		s->skip--;
		return 0;
	}
	if (c == 0xC5 && (u8)s->n[(at + 1) & (NAME_BUF - 1)] == 0xBF) {
		c = 's';
		s->skip = 1;
	} else if (c == 0xE2 && (u8)s->n[(at + 1) & (NAME_BUF - 1)] == 0x84 && (u8)s->n[(at + 2) & (NAME_BUF - 1)] == 0xAA) {
		c = 'k';
		s->skip = 2;
	} else if (c >= 'A' && c <= 'Z') {
		c += 'a' - 'A';
	}
	s->n[s->w & (NAME_BUF - 1)] = c;
	s->w++;
	return 0;
}
// Pattern `k` against the folded name.
static long match_one(u64 k, void *ctx)
{
	struct scan *s = ctx;
	u32 key = k;
	struct pattern *p = bpf_map_lookup_elem(&patterns, &key);
	if (!p || !p->used)
		return 1;
	if (matches(s->n, s->w, p)) {
		s->hit = 1;
		return 1;
	}
	return 0;
}
// A file on the shared folders whose name is one of the profile's secret patterns.
static __attribute__((always_inline)) int secret(struct dentry *d)
{
	u32 zero = 0;
	u64 *dev = bpf_map_lookup_elem(&shares_dev, &zero);
	struct inode *i = d ? d->d_inode : 0;
	if (!i || !dev || !*dev || i->i_sb->s_dev != *dev)
		return 0;
	struct scan s = {};
	if (bpf_probe_read_kernel_str(s.n, sizeof(s.n), d->d_name.name) < 0)
		return 1;
	bpf_loop(NAME_BUF, fold, &s, 0);
	bpf_loop(PATTERNS, match_one, &s, 0);
	return s.hit;
}

// Opening: a hidden file or folder never, nor a secret by its name; a read-only one, not for writing.
SEC("lsm/file_open")
int file_open(u64 *ctx)
{
	struct file *f = (struct file *)ctx[0];
	u8 r = lookup(&guarded, f->f_inode);
	if (r == HIDDEN)
		return -EACCES;
	if (r == READ_ONLY && (f->f_mode & FMODE_WRITE))
		return -EROFS;
	return secret(f->f_path.dentry) ? -EACCES : 0;
}

// Changing a guarded file's mode, owner, times, size, extended attributes or ACLs. Each function is named after its
// hook: the VM's first program attaches them by that name.
SEC("lsm/inode_setattr")
int inode_setattr(u64 *ctx) { return rule((struct dentry *)ctx[1]) ? -EPERM : 0; }

SEC("lsm/inode_setxattr")
int inode_setxattr(u64 *ctx) { return rule((struct dentry *)ctx[1]) ? -EPERM : 0; }

SEC("lsm/inode_removexattr")
int inode_removexattr(u64 *ctx) { return rule((struct dentry *)ctx[1]) ? -EPERM : 0; }

SEC("lsm/inode_set_acl")
int inode_set_acl(u64 *ctx) { return rule((struct dentry *)ctx[1]) ? -EPERM : 0; }

SEC("lsm/inode_remove_acl")
int inode_remove_acl(u64 *ctx) { return rule((struct dentry *)ctx[1]) ? -EPERM : 0; }

// Making an entry: a file, a folder, a link, a device node.
SEC("lsm/inode_create")
int inode_create(u64 *ctx) { return making((struct inode *)ctx[0]); }

SEC("lsm/inode_mkdir")
int inode_mkdir(u64 *ctx) { return making((struct inode *)ctx[0]); }

SEC("lsm/inode_symlink")
int inode_symlink(u64 *ctx) { return making((struct inode *)ctx[0]); }

SEC("lsm/inode_mknod")
int inode_mknod(u64 *ctx) { return making((struct inode *)ctx[0]); }

// Deleting a guarded file or folder, or anything in a LOCKED folder.
SEC("lsm/inode_unlink")
int inode_unlink(u64 *ctx) { return rule((struct dentry *)ctx[1]) ? -EPERM : taking((struct inode *)ctx[0]); }

SEC("lsm/inode_rmdir")
int inode_rmdir(u64 *ctx)
{
	struct dentry *d = (struct dentry *)ctx[1];
	if (rule(d) || lookup(&dirs, d->d_inode))
		return -EPERM;
	return taking((struct inode *)ctx[0]);
}

// Renaming a guarded entry or a secret (it would be read under its new name), over one, or out of or into a LOCKED
// folder.
SEC("lsm/inode_rename")
int inode_rename(u64 *ctx)
{
	struct dentry *from = (struct dentry *)ctx[1], *to = (struct dentry *)ctx[3];
	if (rule(from) || rule(to) || lookup(&dirs, from->d_inode) || lookup(&dirs, to->d_inode) || secret(from))
		return -EPERM;
	int r = taking((struct inode *)ctx[0]);
	return r ? r : making((struct inode *)ctx[2]);
}

// A hard link to a guarded file or a secret, or one made in a LOCKED folder.
SEC("lsm/inode_link")
int inode_link(u64 *ctx)
{
	if (rule((struct dentry *)ctx[0]) || secret((struct dentry *)ctx[0]))
		return -EPERM;
	return making((struct inode *)ctx[1]);
}

char LICENSE[] SEC("license") = "GPL";

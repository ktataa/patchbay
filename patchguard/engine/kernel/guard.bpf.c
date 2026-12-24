// Patchguard's file guard, in the VM's kernel (a BPF LSM program, built with the kernel: kernel/Dockerfile).
//
// What a profile hides or locks is decided here by identity (device and inode), whatever name or way reaches it. A guard
// on names alone could be walked around: Apple's file sharing ignores letter case and Unicode forms and Linux doesn't, so
// .ENV is another name for .env on the Mac, and .git/CONFIG for .git/config. The VM's first program fills the maps
// before the agent starts:
//   guarded: a file or folder hidden (never opened) or read only (never written, changed, renamed, deleted or linked);
//   dirs:    a folder whose content can't change (LOCKED: .git/hooks), or where some names can't be made (NAMES: in a
//            .git folder, `commondir` or `config` that would send git to settings the agent wrote);
//   names:   those names, by folder, in lower case. In a NAMES folder a name with any non-ASCII byte is refused too: the
//            Mac's disk could read it as one of them (`ſ` is `s` there).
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
enum { LOCKED = 1, NAMES = 2 };
enum { EPERM = 1, EACCES = 13, EROFS = 30 };
#define FMODE_WRITE 0x2
#define BPF_MAP_TYPE_HASH 1
#define NAME_MAX_GUARDED 32

struct key { u64 dev; u64 ino; };
struct name_key { u64 dev; u64 ino; char name[NAME_MAX_GUARDED]; };
struct {
	__uint(type, BPF_MAP_TYPE_HASH);
	__uint(max_entries, 65536);
	__type(key, struct key);
	__type(value, u8);
} guarded SEC(".maps");
struct {
	__uint(type, BPF_MAP_TYPE_HASH);
	__uint(max_entries, 65536);
	__type(key, struct key);
	__type(value, u8);
} dirs SEC(".maps");
struct {
	__uint(type, BPF_MAP_TYPE_HASH);
	__uint(max_entries, 16384);
	__type(key, struct name_key);
	__type(value, u8);
} names SEC(".maps");

static void *(*bpf_map_lookup_elem)(void *map, const void *key) = (void *)1;
static long (*bpf_probe_read_kernel_str)(void *dst, u32 size, const void *src) = (void *)115;

struct super_block { u32 s_dev; } __attribute__((preserve_access_index));
struct inode { unsigned long i_ino; struct super_block *i_sb; } __attribute__((preserve_access_index));
struct qstr { const unsigned char *name; } __attribute__((preserve_access_index));
struct dentry { struct inode *d_inode; struct qstr d_name; } __attribute__((preserve_access_index));
struct file { struct inode *f_inode; unsigned int f_mode; } __attribute__((preserve_access_index));

static __attribute__((always_inline)) u8 lookup(void *map, struct inode *i)
{
	if (!i)
		return 0;
	struct key k = { .dev = i->i_sb->s_dev, .ino = i->i_ino };
	u8 *v = bpf_map_lookup_elem(map, &k);
	return v ? *v : 0;
}
static __attribute__((always_inline)) u8 rule(struct dentry *d) { return d ? lookup(&guarded, d->d_inode) : 0; }

// Making `d` in folder `dir`: refused in a LOCKED folder, and for a guarded name (or a non-ASCII one) in a NAMES folder.
static __attribute__((always_inline)) int making(struct inode *dir, struct dentry *d)
{
	u8 flags = lookup(&dirs, dir);
	if (!flags)
		return 0;
	if (flags & LOCKED)
		return -EPERM;
	struct name_key k = { .dev = dir->i_sb->s_dev, .ino = dir->i_ino };
	if (bpf_probe_read_kernel_str(k.name, sizeof(k.name), d->d_name.name) < 0)
		return -EPERM;
	for (int i = 0; i < NAME_MAX_GUARDED; i++) {
		u8 c = k.name[i];
		if (!c)
			break;
		if (c >= 0x80)
			return -EPERM;
		if (c >= 'A' && c <= 'Z')
			k.name[i] = c + ('a' - 'A');
	}
	return bpf_map_lookup_elem(&names, &k) ? -EPERM : 0;
}
// Taking an entry out of folder `dir` (deleting, renaming away): refused in a LOCKED folder.
static __attribute__((always_inline)) int taking(struct inode *dir) { return (lookup(&dirs, dir) & LOCKED) ? -EPERM : 0; }

// Opening: a hidden file or folder never; a read-only one, not for writing.
SEC("lsm/file_open")
int file_open(u64 *ctx)
{
	struct file *f = (struct file *)ctx[0];
	u8 r = lookup(&guarded, f->f_inode);
	if (r == HIDDEN)
		return -EACCES;
	if (r == READ_ONLY && (f->f_mode & FMODE_WRITE))
		return -EROFS;
	return 0;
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
int inode_create(u64 *ctx) { return making((struct inode *)ctx[0], (struct dentry *)ctx[1]); }

SEC("lsm/inode_mkdir")
int inode_mkdir(u64 *ctx) { return making((struct inode *)ctx[0], (struct dentry *)ctx[1]); }

SEC("lsm/inode_symlink")
int inode_symlink(u64 *ctx) { return making((struct inode *)ctx[0], (struct dentry *)ctx[1]); }

SEC("lsm/inode_mknod")
int inode_mknod(u64 *ctx) { return making((struct inode *)ctx[0], (struct dentry *)ctx[1]); }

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

// Renaming a guarded entry, over one, out of or into a LOCKED folder, or to a guarded name.
SEC("lsm/inode_rename")
int inode_rename(u64 *ctx)
{
	struct dentry *from = (struct dentry *)ctx[1], *to = (struct dentry *)ctx[3];
	if (rule(from) || rule(to) || lookup(&dirs, from->d_inode) || lookup(&dirs, to->d_inode))
		return -EPERM;
	int r = taking((struct inode *)ctx[0]);
	return r ? r : making((struct inode *)ctx[2], to);
}

// A hard link to a guarded file, or one made in a guarded folder.
SEC("lsm/inode_link")
int inode_link(u64 *ctx)
{
	if (rule((struct dentry *)ctx[0]))
		return -EPERM;
	return making((struct inode *)ctx[1], (struct dentry *)ctx[2]);
}

char LICENSE[] SEC("license") = "GPL";

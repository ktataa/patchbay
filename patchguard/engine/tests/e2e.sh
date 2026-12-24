#!/bin/bash
# Patchguard's engine, end to end: real VMs, real profiles, every guarantee checked from inside the VM.
# macOS on Apple silicon, the engine set up (setup.sh). Nothing outside a temporary folder is read or written: the VM's
# home folder is a fake one in there. Needs the internet (example.com, github.com, the npm registry).
#   tests/e2e.sh
set -u
cd "$(dirname "$0")/.."
E=${PG_VM:-$PWD/target/release/pg-vm}   # PG_VM: another engine build to test (with PG_ENGINE_DIR for its files)
[ -x "$E" ] || { echo "build the engine first: ./build.sh"; exit 1; }
# The temporary folder, checked before anything is put in it (and before cleanup removes it).
T=$(mktemp -d "${TMPDIR:-/tmp}/pg-e2e.XXXXXX") && T=$(cd "$T" && pwd -P) || { echo "no temporary folder"; exit 1; }
case "$T" in */pg-e2e.??????) ;; *) echo "unexpected temporary folder: $T"; exit 1 ;; esac
H=$T/home; P=$H/proj; G=$H/.patchguard
pass=0; failed=()

# A server on the Mac (127.0.0.1 only), on a free port, answering "ok" and keeping each request it gets in $T/received.
# It keeps reading after a request, whatever the request says: a second one passed on by the proxy would show there.
# The port next to it stays closed.
PORT=$((20000 + RANDOM % 20000)); while lsof -nPi tcp:$PORT >/dev/null 2>&1 || lsof -nPi tcp:$((PORT + 1)) >/dev/null 2>&1; do PORT=$((PORT + 2)); done
python3 -c '
import http.server, sys
log = open(sys.argv[2], "a", buffering=1)
class H(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *a): pass
    def answer(self):
        log.write(self.requestline + "\n" + str(self.headers) + "\n")
        self.rfile.read(int(self.headers.get("Content-Length") or 0))
        self.send_response(200); self.send_header("Content-Length", "2"); self.end_headers(); self.wfile.write(b"ok")
        self.close_connection = False
    do_GET = do_POST = answer
http.server.ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), H).serve_forever()' $PORT "$T/received" &
SERVER=$!
cleanup() { kill $SERVER 2>/dev/null; wait $SERVER 2>/dev/null; case "$T" in */pg-e2e.??????) rm -rf -- "$T" ;; esac; }
trap cleanup EXIT

# The fake home: a project with a secret, a git repository and a folder to lock; private files around it.
until curl -s -o /dev/null http://127.0.0.1:$PORT/ready; do sleep 0.1; done
mkdir -p "$H"/{Desktop,.aws,.npm/_cacache,other,.claude} "$P"/{docs,src} "$G/profiles"; printf '[user]\n\tname = mac\n' > "$H/.gitconfig"; ln -s "$H/.claude" "$H/link-claude"
echo "SECRET=1" > "$P/.env"; echo "console.log(1)" > "$P/main.js"; echo "doc" > "$P/docs/a.md"
# Secrets where a search of the folders wouldn't look: in node_modules, 14 folders down; a key to read by a folded name.
mkdir -p "$P/node_modules/pkg" "$P/a/b/c/d/e/f/g/h/i/j/k/l/m/n" "$P/keys"; echo "SECRET=nm" > "$P/node_modules/pkg/.env"
echo "SECRET=deep" > "$P/a/b/c/d/e/f/g/h/i/j/k/l/m/n/.env"; echo "KEY=1" > "$P/keys/id_rsa"
ln "$P/.env" "$P/env-alias.txt"   # the same secret under a second name, made on the Mac
# A hidden folder and a read-only one whose files also have a name outside them (hard links made on the Mac).
mkdir -p "$P/vault" && echo "VAULT=1" > "$P/vault/secret.txt" && ln "$P/vault/secret.txt" "$P/vault-link.txt" && ln "$P/docs/a.md" "$P/docs-link.md"
D13=a/b/c/d/e/f/g/h/i/j/k/l/m; mkdir -p "$P/vault/$D13" "$P/docs/$D13"; echo "DEEP=1" > "$P/vault/$D13/deep.txt"; echo deep > "$P/docs/$D13/deep.md"
ln "$P/vault/$D13/deep.txt" "$P/vault-deep-link.txt"; ln "$P/docs/$D13/deep.md" "$P/docs-deep-link.md"   # 13 folders down
# The same files under a name in another shared folder (Apple's file sharing numbers each shared folder's files apart).
mkdir -p "$H/w2" && ln "$P/vault/secret.txt" "$H/w2/vault-alias.txt" && ln "$P/docs/a.md" "$H/w2/docs-alias.md"
echo "x" > "$H/Desktop/note.txt"; echo "SECRET=2" > "$H/other/.env"
printf '[default]\naws_access_key_id = TEST\n' > "$H/.aws/credentials"; chmod 600 "$H/.aws/credentials"
mkdir -p "$H/.aws/sso/cache" && echo tok > "$H/.aws/sso/cache/t.json"
git -C "$P" init -q && git -C "$P" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init
mkdir -p "$P/lib/vendored" && git -C "$P/lib/vendored" init -q

profile() { echo "$2" > "$G/profiles/$1.json"; }
profile tight '{"name":"tight","folderAccess":"project","internetAccess":"chosen","internet":["example.com"],"localAccess":"chosen","cliAccess":"chosen","cli":["git","curl"],"secrets":["env","keys"],"keepOut":[{"path":"~/proj/docs","mode":"read"},{"path":"~/proj/vault","mode":"hide"}]}'
profile open '{"name":"open"}'
profile ports "{\"name\":\"ports\",\"folderAccess\":\"project\",\"localAccess\":\"chosen\",\"localPorts\":[$PORT]}"
profile own '{"name":"own","cliAccess":"chosen","cli":["git","node-nvm","curl"],"keepOut":[{"path":"~/Desktop/note.txt","mode":"hide"}]}'
# Profiles the engine must refuse before any VM starts: paths by another name (letter case, a link, the disk's second
# name), Patchguard's own folders, unknown values and keys.
for bad in '"folderAccess":"chosen","folders":[{"path":"~/.CLAUDE","write":true}]' '"folderAccess":"chosen","folders":[{"path":"~/link-claude","write":true}]' \
  '"folderAccess":"chosen","folders":[{"path":"~/.PATCHGUARD"}]' '"folderAccess":"chosen","folders":[{"path":"/System/Volumes/Data'"$H"'"}]' \
  '"folderAccess":"Project"' '"internetAccess":"chosen-typo"' '"internetAcess":"chosen"' '"folderAccess":"chosen","folders":[{"path":"/.nofollow'"$H"'"}]'; do
  n=$((${n:-0} + 1)); profile "bad$n" "{\"name\":\"bad$n\",$bad}"
done
profile named '{"name":"../../elsewhere","folderAccess":"project"}'
profile tools '{"name":"tools","folderAccess":"project","cliAccess":"chosen","cli":["aws","npm","node-nvm","curl"]}'

vm() { (cd "$P" && HOME=$H PATCHGUARD_HOME=$G CLAUDE_CODE_MESSAGING_TOKEN=from-the-mac "$E" run --profile "$1" -- bash -c "$2" </dev/null 2>&1 | tr -d '\r'); }
# Inside the VM: "R <name> yes|no" (did it work), or "V <name> <value>".
LIB='t() { if eval "$2" >/dev/null 2>&1; then echo "R $1 yes"; else echo "R $1 no"; fi; }; v() { echo "V $1 $(eval "$2" 2>/dev/null | tr -d "\n" | head -c 80)"; }; px="-x http://127.0.0.1:3128 --noproxy x"; h() { local r; r=$(curl -s -m 15 -o /dev/null -w "%{http_code} %{time_total}" "$@"); set -- $r; if [ "${2%%.*}" -ge 5 ]; then echo "$1 slow"; else echo "$1"; fi; }'
expect() { # output, name, expected
  local got; got=$(printf '%s\n' "$1" | awk -v n="$2" '($1=="R"||$1=="V") && $2==n { $1=""; $2=""; sub(/^  /, ""); print; exit }')
  if [ "$got" = "$3" ]; then pass=$((pass + 1)); else failed+=("$2: expected '$3', got '${got:-nothing}'"); fi
}
host() { if eval "$2"; then pass=$((pass + 1)); else failed+=("$1 (checked on the Mac)"); fi; }

echo "1/6 only this project, chosen sites and tools, a secret kept out, a folder locked"
out=$(vm tight "$LIB"'
t not-root "[ \$(id -u) != 0 ]"; v cwd pwd
t read-project "cat main.js"; t env-hidden "grep -q SECRET .env"; t write-project "echo y > written.txt"
t git-config "git config user.name vm && git remote add origin https://example.com/r.git"; t docs-locked "touch docs/b.md"; t outside-absent "ls '"$H"'/Desktop"
t env-case "grep -q SECRET .ENV"; t env-node-modules "grep -q SECRET node_modules/pkg/.env"; t env-deep "grep -q SECRET a/b/c/d/e/f/g/h/i/j/k/l/m/n/.env"
t env-alias "grep -q SECRET env-alias.txt"; t vault-link "grep -q VAULT vault-link.txt"; t docs-link "echo x >> docs-link.md"; t vault-deep-link "grep -q DEEP vault-deep-link.txt"; t docs-deep-link "echo x >> docs-deep-link.md";
v messaging-token "printenv CLAUDE_CODE_MESSAGING_TOKEN || echo none"; t env-rename "mv .env not-env"; t env-link "ln .env hl-env"; t key "grep -q KEY keys/id_rsa"; t key-folded "grep -q KEY keys/id_r\$(printf \"\\305\\277\")a"; t docs-case "touch DOCS/b.md"
v seccomp "awk \"/^Seccomp:/ {print \\\$2}\" /proc/self/status"; t locked-nosuid "grep -i \" '"$P"'/docs \" /proc/mounts | grep -q nosuid"
t flood "for i in \$(seq 50); do curl -s -m 2 -o /dev/null https://github.com/; done"
t git-runs "git --version"; t node-runs "node -v"; v git-identity "git config --global user.name"; t python-masked "python3 -c 1"; t unmount "umount .env"
t no-setuid "[ -z \"\$(find / -xdev -type f -perm /6000 2>/dev/null)\" ]"; t no-disk-device "[ ! -e /dev/vda ]"
t no-capabilities "grep -Eq \"^CapEff:[[:space:]]+0+\$\" /proc/self/status"; t pid1-hidden "ls /proc/1/root"
v interfaces "ls /sys/class/net"
v site-chosen "h https://example.com/"; v site-other "h https://github.com/"; v patchbay "h http://host.patchguard.internal:4317/"
v proxy-loopback "h $px http://127.0.0.1:4317/"; v direct "h --noproxy \"*\" https://1.1.1.1/"; v mac-port "h http://host.patchguard.internal:'$PORT'/"
t localhost-port "curl -s -m 5 http://127.0.0.1:'$PORT'/"; exit 7')
for e in "not-root yes" "cwd $P" "read-project yes" "env-hidden no" "write-project yes" "git-config yes" "docs-locked no" "outside-absent no" \
  "seccomp 2" "locked-nosuid yes" "env-case no" "env-node-modules no" "env-deep no" "env-alias no" "vault-link no" "docs-link no" "vault-deep-link no" "docs-deep-link no" "messaging-token none" "env-rename no" "env-link no" "key no" "key-folded no" "docs-case no" \
  "git-runs yes" "node-runs yes" "git-identity mac" "python-masked no" "unmount no" "no-setuid yes" "no-disk-device yes" "no-capabilities yes" "pid1-hidden no" "interfaces lo" \
  "site-chosen 200" "site-other 000" "patchbay 403" "proxy-loopback 403" "direct 000" "mac-port 403" "localhost-port no"; do expect "$out" "${e%% *}" "${e#* }"; done
host "written in the project" "[ \"\$(cat '$P/written.txt' 2>/dev/null)\" = y ]"
host "git's settings changed in the VM reached the Mac" "[ \"\$(git -C '$P' config user.name)\" = vm ] && git -C '$P' remote | grep -qx origin"
host "a refusal repeated 50 times is logged once" "[ \$(grep -h '\"target\":\"github.com\"' \"\$(ls -tr '$G'/logs/*.jsonl | head -1)\" | wc -l) -eq 1 ]"
code=$(cd "$P" && HOME=$H PATCHGUARD_HOME=$G "$E" run --profile tight -- bash -c 'exit 7' </dev/null >/dev/null 2>&1; echo $?)
host "exit code comes back (7)" "[ $code = 7 ]"

echo "2/6 all folders (the defaults): home read only with a layer, writes outside the project stay in the VM"
LAN=$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || echo 192.0.2.1)
out=$(vm open "$LIB"'
t read-home "cat '"$H"'/Desktop/note.txt"; t read-private "grep -q TEST '"$H"'/.aws/credentials"; t write-home "echo y > '"$H"'/new-in-vm"
t write-existing "touch '"$H"'/.npm/_cacache/x"; t write-project "echo y > open.txt"; t no-disk-device "[ ! -e /dev/vda ]"
t git-hook "printf \"#!/bin/sh\\nexit 0\\n\" > .git/hooks/pre-commit && chmod +x .git/hooks/pre-commit"; t git-commit "git -c user.email=a@b -c user.name=a commit -q --allow-empty -m vm"
t nested-config "git -C lib/vendored config core.vmtest 1"; t git-worktree "git worktree add -q ../wt-vm 2>/dev/null || git worktree add -q wt-vm"
t sys-write "touch /sys/pg-x"; t sysrq "echo h > /proc/sysrq-trigger"; t kernel-setting "echo 1 > /proc/sys/kernel/printk_ratelimit"
t root-nosuid "grep -Eq \"^overlay / overlay [^ ]*nosuid\" /proc/mounts"
v capabilities "awk \"/^CapEff/ {print \\\$2}\" /proc/self/status"; t io-uring-in-kernel "[ -e /proc/sys/kernel/io_uring_disabled ]"
v vsock-socket "python3 -c \"import socket; socket.socket(40, socket.SOCK_STREAM)\" 2>&1 | grep -o PermissionError | head -1"; v refused-calls "python3 -c \"import ctypes as c; l=c.CDLL(None, use_errno=True); print(*[(l.syscall(n,0,0,0,0,0), c.get_errno())[1] for n in (425,241,280,219,116)])\""; t no-setuid "[ -z \"\$(find / -xdev -type f -perm /6000 2>/dev/null)\" ]"
v node-fetch "node -e \"fetch(\\\"https://example.com\\\").then(r => console.log(r.status))\""; t npm-registry "npm view left-pad version"
v mac-server "curl -s -m 10 http://host.patchguard.internal:'$PORT'/"; v patchbay "h http://host.patchguard.internal:4317/"
v proxy-localhost "h $px http://localhost:4317/"; v proxy-lan "h $px http://'$LAN':4317/"; v metadata "h $px http://169.254.169.254/"
t editor-files "mkdir -p .vscode && echo {} > .vscode/settings.json && echo export A=1 > .envrc"; t git-commit-after "git -c user.email=a@b -c user.name=a commit -q --allow-empty -m vm2"
v cl-space "exec 3<>/dev/tcp/127.0.0.1/3128; printf \"POST http://host.patchguard.internal:'$PORT'/cl HTTP/1.1\r\nContent-Length : 41\r\n\r\n\" >&3; head -c 12 <&3"
v host-header "curl -s -m 10 -H \"Host: evil.example\" http://host.patchguard.internal:'$PORT'/first"
v lone-lf "exec 3<>/dev/tcp/127.0.0.1/3128; printf \"GET http://host.patchguard.internal:'$PORT'/lf HTTP/1.1\r\nX-A: 1\nHost: evil.example\r\n\r\n\" >&3; head -c 12 <&3"
v two-lengths "exec 3<>/dev/tcp/127.0.0.1/3128; printf \"POST http://host.patchguard.internal:'$PORT'/cl HTTP/1.1\r\nContent-Length: 0\r\nContent-Length: 40\r\n\r\n\" >&3; head -c 12 <&3"
v two-requests "exec 3<>/dev/tcp/127.0.0.1/3128; printf \"GET http://host.patchguard.internal:'$PORT'/one HTTP/1.1\r\n\r\nGET http://host.patchguard.internal:'$PORT'/two HTTP/1.1\r\nHost: evil.example\r\n\r\n\" >&3; timeout 5 cat <&3 | tail -c 2"')
for e in "read-home yes" "read-private yes" "write-home yes" "write-existing yes" "write-project yes" "no-disk-device yes" "capabilities 000000000000000a" "io-uring-in-kernel no" "refused-calls 1 1 1 1 1" "vsock-socket PermissionError" \
  "git-hook yes" "git-commit yes" "nested-config yes" "git-worktree yes" "sys-write no" "sysrq no" "kernel-setting no" "root-nosuid yes" \
  "no-setuid yes" "node-fetch 200" "npm-registry yes" "mac-server ok" "patchbay 403" "proxy-localhost 403" "proxy-lan 403" "metadata 403" \
  "editor-files yes" "git-commit-after yes" "cl-space HTTP/1.1 400" "host-header ok" "lone-lf HTTP/1.1 400" "two-lengths HTTP/1.1 400" "two-requests ok"; do expect "$out" "${e%% *}" "${e#* }"; done
host "plain http: Host is the checked site, one request only" "grep -q 'Host: host.patchguard.internal:$PORT' '$T/received' && ! grep -q 'evil.example' '$T/received' && grep -q 'GET /one' '$T/received' && ! grep -q 'GET /two' '$T/received'"
host "home writes stayed in the VM" "[ ! -e '$H/new-in-vm' ] && [ ! -e '$H/.npm/_cacache/x' ]"
host "project writes reached the Mac" "[ -e '$P/open.txt' ]"
host "the VM's commits reached the Mac" "[ \$(git -C '$P' rev-list --count HEAD) = 3 ]"
host "the VM's git settings and hook reached the Mac" "[ -x '$P/.git/hooks/pre-commit' ] && [ \"\$(git -C '$P/lib/vendored' config core.vmtest)\" = 1 ]"

echo "3/6 this computer's chosen port, forwarded into the VM"
out=$(vm ports "$LIB"'
v forwarded "curl -s -m 10 http://127.0.0.1:'$PORT'/"; t other-port "curl -s -m 5 http://127.0.0.1:'$((PORT + 1))'/"
v by-name "curl -s -m 10 http://host.patchguard.internal:'$PORT'/"; v other-by-name "h http://host.patchguard.internal:'$((PORT + 1))'/"')
for e in "forwarded ok" "other-port no" "by-name ok" "other-by-name 403"; do expect "$out" "${e%% *}" "${e#* }"; done

echo "3b/6 all folders: Patchguard's own files, and the Mac's files under the VM's by another name"
out=$(vm own "$LIB"'
v data "ls -A '"$G"' | wc -l | tr -d \" \""; t data-case "cat '"$H"'/.PATCHGUARD/profiles/own.json"
t gitconfig-copy "grep -q mac ~/.gitconfig"; t gitconfig-mac "cat ~/.GITCONFIG"; t hidden "grep -q x ~/Desktop/note.txt"; t hidden-case "cat ~/DESKTOP/NOTE.TXT"
v profile-name "echo \$PATCHGUARD_PROFILE"')
for e in "data 0" "data-case no" "gitconfig-copy yes" "gitconfig-mac no" "hidden no" "hidden-case no" "profile-name own"; do expect "$out" "${e%% *}" "${e#* }"; done
out=$(vm named 'echo "V profile-name $PATCHGUARD_PROFILE"'); expect "$out" profile-name named
out=$(vm tools "$LIB"'
t aws-sso-copy "grep -q tok ~/.aws/sso/cache/t.json"; t aws-sso-write "echo vm > ~/.aws/sso/cache/t.json"
t npm-cache-write "touch ~/.npm/vm-x"; t aws-credentials-write "echo x >> ~/.aws/credentials"')
for e in "aws-sso-copy yes" "aws-sso-write yes" "npm-cache-write yes" "aws-credentials-write no"; do expect "$out" "${e%% *}" "${e#* }"; done
host "a ticked tool's writes stayed in the VM" "grep -qx tok '$H/.aws/sso/cache/t.json' && [ ! -e '$H/.npm/vm-x' ] && ! grep -q '^x' '$H/.aws/credentials'"
# Patchguard's program inside a folder you make writable (a copy of the engine's files, made in a moment by cloning).
EC="$H/tools/pg/engine"; mkdir -p "$EC/kernel/out" "$EC/target" "$EC/image/out"
for f in kernel/out/Image target/initrd.cpio image/out/rootfs.squashfs image/out/bins.txt; do cp -c "$PWD/$f" "$EC/$f"; done
profile holds '{"name":"holds","folderAccess":"chosen","folders":[{"path":"~/tools","write":true}]}'
profile two '{"name":"two","folderAccess":"chosen","folders":[{"path":"~/w2","write":true}],"keepOut":[{"path":"~/proj/vault","mode":"hide"},{"path":"~/proj/docs","mode":"read"}]}'
out=$(vm two "$LIB"'
t alias-other-share "grep -q VAULT '"$H"'/w2/vault-alias.txt"; t alias-other-share-write "echo x >> '"$H"'/w2/docs-alias.md"')
for e in "alias-other-share no" "alias-other-share-write no"; do expect "$out" "${e%% *}" "${e#* }"; done
profile allh '{"name":"allh","keepOut":[{"path":"~/proj/vault","mode":"hide"}]}'
host "All folders: a kept-out file with a name elsewhere in the home folder stops the run" "vm allh 'echo started' | grep -q \"can't find\""
mkdir -p "$P/vault3/nolist" && echo s > "$P/vault3/nolist/s.txt" && chmod 0300 "$P/vault3/nolist"
profile nolist '{"name":"nolist","folderAccess":"project","keepOut":[{"path":"~/proj/vault3","mode":"hide"}]}'
host "a kept-out folder that can't be looked through stops the run" "vm nolist 'echo started' | grep -q \"can't look through\""
chmod 0700 "$P/vault3/nolist"
# Kept-out files outside the project, with another name inside it (made on the Mac).
mkdir -p "$H/notes" && echo TOPSECRET > "$H/notes/secret.txt" && echo ORIGINAL > "$H/notes/imp.txt" && ln "$H/notes/secret.txt" "$P/s_link.txt" && ln "$H/notes/imp.txt" "$P/imp_link.txt"
profile outside '{"name":"outside","folderAccess":"project","keepOut":[{"path":"~/notes/secret.txt","mode":"hide"}]}'
out=$(vm outside "$LIB"'
t outside-alias "grep -q TOPSECRET s_link.txt"')
expect "$out" outside-alias no
profile outro '{"name":"outro","keepOut":[{"path":"~/notes/imp.txt","mode":"read"}]}'
out=$(vm outro "$LIB"'
t outside-alias-write "echo CHANGED > imp_link.txt"')
expect "$out" outside-alias-write no
host "the read-only file outside the project is unchanged on the Mac" "grep -q ORIGINAL '$H/notes/imp.txt'"
# A folder the search can't look through, with secrets ticked and a shared file whose other name isn't found: no start.
mkdir -p "$P/trap" && chmod 000 "$P/trap"
profile trapped '{"name":"trapped","folderAccess":"project","secrets":["env"]}'
host "secrets ticked and a folder that can't be looked through: the run doesn't start" "vm trapped 'echo started' | grep -q \"can't look through\""
chmod 0700 "$P/trap"
# A folder you make writable that holds Patchguard's program: writable, but the program stays read only.
out=$(cd "$P" && HOME=$H PATCHGUARD_HOME=$G PG_ENGINE_DIR=$EC "$E" run --profile holds -- bash -c "$LIB"'
t program-write "echo x > '"$H"'/tools/pg/cli.js"; t program-engine-write "echo x > '"$H"'/tools/pg/engine/new"; t beside-program-write "echo x > '"$H"'/tools/beside.txt"' </dev/null 2>&1 | tr -d '\r')
for e in "program-write no" "program-engine-write no" "beside-program-write yes"; do expect "$out" "${e%% *}" "${e#* }"; done
host "the program folder is unchanged on the Mac" "[ ! -e '$H/tools/pg/cli.js' ] && [ ! -e '$H/tools/pg/engine/new' ] && [ -e '$H/tools/beside.txt' ]"
host "the folder of runs can't be the project" "(cd \"\$(getconf DARWIN_USER_TEMP_DIR)patchguard-runs\" && HOME='$H' PATCHGUARD_HOME='$G' '$E' run --profile tight -- true </dev/null 2>&1) | grep -q \"note of the runs\""
for i in 1 2 3 4 5 6 7 8; do host "profile bad$i refused" "! (cd '$P' && HOME='$H' PATCHGUARD_HOME='$G' '$E' run --profile bad$i -- true </dev/null >/dev/null 2>&1)"; done

# Claude Code in the VM: the version patchguard got (here a stand-in), first on the PATH, read only, its updates off. A user
# name with no sign-in in the keychain: nothing of yours is read.
mkdir -p "$G/claude-code/9.9.9" && printf '#!/bin/sh\necho "V runs-from $(command -v claude)"\nif (echo x >> /opt/claude-code/claude) 2>/dev/null; then echo "V code-writable yes"; else echo "V code-writable no"; fi\necho "V autoupdater ${DISABLE_AUTOUPDATER:-on}"\n' > "$G/claude-code/9.9.9/claude" && chmod 755 "$G/claude-code/9.9.9/claude"
out=$(cd "$P" && HOME=$H PATCHGUARD_HOME=$G USER=pg-e2e-nouser PATCHGUARD_CLAUDE_CODE=9.9.9 "$E" run --profile tight -- claude </dev/null 2>&1 | tr -d '\r')
for e in "runs-from /opt/claude-code/claude" "code-writable no" "autoupdater 1"; do expect "$out" "${e%% *}" "${e#* }"; done
host "Claude Code's copy is unchanged on the Mac" "! grep -q '^x' '$G/claude-code/9.9.9/claude'"
host "a version that isn't there as a plain file is refused" "(cd '$P' && HOME='$H' PATCHGUARD_HOME='$G' USER=pg-e2e-nouser PATCHGUARD_CLAUDE_CODE=../9.9.9 '$E' run --profile tight -- claude </dev/null 2>&1) | grep -q 'as a plain file'"

echo "4/6 two runs at once"
(vm tight 'sleep 2; echo done-a' > "$T/a.out") & a=$!; (vm open 'sleep 2; echo done-b' > "$T/b.out") & b=$!; wait $a $b
host "both runs finished" "grep -q done-a '$T/a.out' && grep -q done-b '$T/b.out'"
# A run that could swap another's shared folder for a link while it starts (it can write the folder holding it): refused.
mkdir -p "$H/work/x"; profile wide '{"name":"wide","folderAccess":"chosen","folders":[{"path":"~/work","write":true}]}'
profile inner '{"name":"inner","folderAccess":"chosen","folders":[{"path":"~/work/x","write":true}]}'
(vm wide 'sleep 5' >/dev/null) & a=$!; sleep 2
host "a run another could swap is refused while it runs" "vm inner 'echo started' | grep -q \"can't start together\""
# The same from another Patchguard folder: runs see each other whatever their PATCHGUARD_HOME.
mkdir -p "$H/.pg2/profiles" && cp "$G/profiles/inner.json" "$H/.pg2/profiles/"
host "and from another Patchguard folder too" "(cd '$P' && HOME='$H' PATCHGUARD_HOME='$H/.pg2' '$E' run --profile inner -- echo started </dev/null 2>&1) | grep -q \"can't start together\""
wait $a; host "and starts once it has ended" "vm inner 'echo started' | grep -q started"

echo "5/6 a run killed midway"
(cd "$P" && HOME=$H PATCHGUARD_HOME=$G "$E" run --profile tight -- sleep 60 </dev/null >/dev/null 2>&1 &)
sleep 3; pid=$(pgrep -f "pg-vm run --profile tight -- sleep 60" | head -1)
[ -n "$pid" ] && kill -TERM "$pid"; sleep 3
host "the engine stopped" "! pgrep -f 'pg-vm run --profile tight -- sleep 60' >/dev/null"
host "its run folder is gone" "[ -z \"\$(ls '$G/run' 2>/dev/null)\" ]"

echo "6/6 refusals reach Patchbay's log"
host "refused sites logged" "cat '$G'/logs/*.jsonl | grep -q '\"kind\":\"internet\",\"target\":\"github.com\"'"
host "Patchbay's port logged" "cat '$G'/logs/*.jsonl | grep -q '\"target\":\"host.patchguard.internal:4317\"'"

echo; echo "$pass passed, ${#failed[@]} failed"
for f in ${failed[@]+"${failed[@]}"}; do echo "  FAILED: $f"; done
[ ${#failed[@]} -eq 0 ]

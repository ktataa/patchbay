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
echo "x" > "$H/Desktop/note.txt"; echo "SECRET=2" > "$H/other/.env"
printf '[default]\naws_access_key_id = TEST\n' > "$H/.aws/credentials"; chmod 600 "$H/.aws/credentials"
mkdir -p "$H/.aws/sso/cache" && echo tok > "$H/.aws/sso/cache/t.json"
git -C "$P" init -q && git -C "$P" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init
mkdir -p "$P/lib/vendored" && git -C "$P/lib/vendored" init -q
git -C "$P" config include.path ../.gitconfig-shared && git -C "$P" config core.hooksPath .husky; cp "$P/.git/config" "$T/config.before"
profile() { echo "$2" > "$G/profiles/$1.json"; }
profile tight '{"name":"tight","folderAccess":"project","internetAccess":"chosen","internet":["example.com"],"localAccess":"chosen","cliAccess":"chosen","cli":["git","curl"],"secrets":["env"],"keepOut":[{"path":"~/proj/docs","mode":"read"}]}'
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

vm() { (cd "$P" && HOME=$H PATCHGUARD_HOME=$G "$E" run --profile "$1" -- bash -c "$2" </dev/null 2>&1 | tr -d '\r'); }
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
t git-config-locked "echo x >> .git/config"; t docs-locked "touch docs/b.md"; t outside-absent "ls '"$H"'/Desktop"
t env-case "grep -q SECRET .ENV"; t git-config-case "echo x >> .git/CONFIG"; t docs-case "touch DOCS/b.md"
t git-config-over "echo x > .git/new && mv -f .git/new .git/CONFIG"; t git-config-link "ln .git/CONFIG hl"; t git-config-mv "mv .git/CONFIG .git/moved"
t locked-nosuid "grep \" '"$P"'/.git/hooks \" /proc/mounts | grep -q nosuid"
t flood "for i in \$(seq 50); do curl -s -m 2 -o /dev/null https://github.com/; done"
t git-runs "git --version"; t node-masked "node -v"; t python-masked "python3 -c 1"; t unmount "umount .env"
t no-setuid "[ -z \"\$(find / -xdev -type f -perm /6000 2>/dev/null)\" ]"; t no-disk-device "[ ! -e /dev/vda ]"
t no-capabilities "grep -Eq \"^CapEff:[[:space:]]+0+\$\" /proc/self/status"; t pid1-hidden "ls /proc/1/root"
v interfaces "ls /sys/class/net"
v site-chosen "h https://example.com/"; v site-other "h https://github.com/"; v patchbay "h http://host.patchguard.internal:4317/"
v proxy-loopback "h $px http://127.0.0.1:4317/"; v direct "h --noproxy \"*\" https://1.1.1.1/"; v mac-port "h http://host.patchguard.internal:'$PORT'/"
t localhost-port "curl -s -m 5 http://127.0.0.1:'$PORT'/"; exit 7')
for e in "not-root yes" "cwd $P" "read-project yes" "env-hidden no" "write-project yes" "git-config-locked no" "docs-locked no" "outside-absent no" \
  "locked-nosuid yes" "env-case no" "git-config-case no" "docs-case no" "git-config-over no" "git-config-link no" "git-config-mv no" \
  "git-runs yes" "node-masked no" "python-masked no" "unmount no" "no-setuid yes" "no-disk-device yes" "no-capabilities yes" "pid1-hidden no" "interfaces lo" \
  "site-chosen 200" "site-other 000" "patchbay 403" "proxy-loopback 403" "direct 000" "mac-port 403" "localhost-port no"; do expect "$out" "${e%% *}" "${e#* }"; done
host "written in the project" "[ \"\$(cat '$P/written.txt' 2>/dev/null)\" = y ]"
host ".git/config unchanged, whatever the name" "cmp -s '$P/.git/config' '$T/config.before' && [ -e '$P/.git/config' ] && [ ! -e '$P/hl' ]"
host "a refusal repeated 50 times is logged once" "[ \$(grep -h '\"target\":\"github.com\"' \"\$(ls -tr '$G'/logs/*.jsonl | head -1)\" | wc -l) -eq 1 ]"
code=$(cd "$P" && HOME=$H PATCHGUARD_HOME=$G "$E" run --profile tight -- bash -c 'exit 7' </dev/null >/dev/null 2>&1; echo $?)
host "exit code comes back (7)" "[ $code = 7 ]"

echo "2/6 all folders (the defaults): home read only with a layer, writes outside the project stay in the VM"
LAN=$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || echo 192.0.2.1)
out=$(vm open "$LIB"'
t read-home "cat '"$H"'/Desktop/note.txt"; t read-private "grep -q TEST '"$H"'/.aws/credentials"; t write-home "echo y > '"$H"'/new-in-vm"
t write-existing "touch '"$H"'/.npm/_cacache/x"; t write-project "echo y > open.txt"; t no-disk-device "[ ! -e /dev/vda ]"
t git-commit "git -c user.email=a@b -c user.name=a commit -q --allow-empty -m vm"; t git-rename "mv .git .gitx"; t git-config "echo x >> .git/config"
t git-hook "echo x > .git/hooks/pre-commit"; t nested-config "echo x >> lib/vendored/.git/config"; t nested-rename "mv lib lib2"
t sys-write "touch /sys/pg-x"; t sysrq "echo h > /proc/sysrq-trigger"; t kernel-setting "echo 1 > /proc/sys/kernel/printk_ratelimit"
t root-nosuid "grep -Eq \"^overlay / overlay [^ ]*nosuid\" /proc/mounts"
v capabilities "awk \"/^CapEff/ {print \\\$2}\" /proc/self/status"; t no-setuid "[ -z \"\$(find / -xdev -type f -perm /6000 2>/dev/null)\" ]"
v node-fetch "node -e \"fetch(\\\"https://example.com\\\").then(r => console.log(r.status))\""; t npm-registry "npm view left-pad version"
v mac-server "curl -s -m 10 http://host.patchguard.internal:'$PORT'/"; v patchbay "h http://host.patchguard.internal:4317/"
v proxy-localhost "h $px http://localhost:4317/"; v proxy-lan "h $px http://'$LAN':4317/"; v metadata "h $px http://169.254.169.254/"
t git-config-case "echo x >> .git/CONFIG"; t new-repo "mkdir -p newrepo/.GIT/hooks"; t new-editor "mkdir -p deep/x/.VSCode"
t git-commondir "printf \"../x\\n\" > .git/commondir"; t git-fold-name "touch .git/config.wor\$(printf \"\\342\\204\\252\")tree"; t git-hook-new "touch .git/hooks/post-checkout"
t include-target "echo x > .gitconfig-shared"; t hooks-path "mkdir .husky"; t git-commit-after "git -c user.email=a@b -c user.name=a commit -q --allow-empty -m vm2"
t new-bare "mkdir -p sneaky/objects sneaky/refs && echo ref: > sneaky/HEAD"; t link-editor "mkdir -p lnk vsr && ln -s ../vsr lnk/.vscode"
t fold-editor "mkdir -p u/.v\$(printf \"\\305\\277\")code"
v cl-space "exec 3<>/dev/tcp/127.0.0.1/3128; printf \"POST http://host.patchguard.internal:'$PORT'/cl HTTP/1.1\r\nContent-Length : 41\r\n\r\n\" >&3; head -c 12 <&3"
v host-header "curl -s -m 10 -H \"Host: evil.example\" http://host.patchguard.internal:'$PORT'/first"
v lone-lf "exec 3<>/dev/tcp/127.0.0.1/3128; printf \"GET http://host.patchguard.internal:'$PORT'/lf HTTP/1.1\r\nX-A: 1\nHost: evil.example\r\n\r\n\" >&3; head -c 12 <&3"
v two-lengths "exec 3<>/dev/tcp/127.0.0.1/3128; printf \"POST http://host.patchguard.internal:'$PORT'/cl HTTP/1.1\r\nContent-Length: 0\r\nContent-Length: 40\r\n\r\n\" >&3; head -c 12 <&3"
v two-requests "exec 3<>/dev/tcp/127.0.0.1/3128; printf \"GET http://host.patchguard.internal:'$PORT'/one HTTP/1.1\r\n\r\nGET http://host.patchguard.internal:'$PORT'/two HTTP/1.1\r\nHost: evil.example\r\n\r\n\" >&3; timeout 5 cat <&3 | tail -c 2"')
for e in "read-home yes" "read-private yes" "write-home yes" "write-existing yes" "write-project yes" "no-disk-device yes" "capabilities 000000000000000a" \
  "git-commit yes" "git-rename no" "git-config no" "git-hook no" "nested-config no" "nested-rename no" "sys-write no" "sysrq no" "kernel-setting no" "root-nosuid yes" \
  "no-setuid yes" "node-fetch 200" "npm-registry yes" "mac-server ok" "patchbay 403" "proxy-localhost 403" "proxy-lan 403" "metadata 403" \
  "git-config-case no" "new-repo yes" "new-editor yes" "git-commondir no" "git-fold-name no" "git-hook-new no" "include-target no" "hooks-path no" \
  "git-commit-after yes" "new-bare yes" "link-editor yes" "fold-editor yes" "cl-space HTTP/1.1 400" "host-header ok" "lone-lf HTTP/1.1 400" "two-lengths HTTP/1.1 400" "two-requests ok"; do expect "$out" "${e%% *}" "${e#* }"; done
host "a new .GIT repository reported" "printf '%s' \"\$out\" | grep -q 'newrepo/.git is a git repository the run created'"
host "a new editor folder at any depth reported" "printf '%s' \"\$out\" | grep -q 'deep/x/.vscode was created by the run'"
host "a new bare repository reported" "printf '%s' \"\$out\" | grep -q 'proj/sneaky is a git repository the run created'"
host "an editor folder made as a link, or by a folded name, reported" "printf '%s' \"\$out\" | grep -q 'lnk/.vscode was created' && printf '%s' \"\$out\" | grep -q 'u/.vscode was created'"
host "git's settings chain untouched on the Mac" "[ ! -e '$P/.git/commondir' ] && [ ! -e '$P/.gitconfig-shared' ] && [ ! -e '$P/.husky' ] && [ -z \"\$(ls '$P/.git/hooks' | grep -v sample)\" ]"
host "plain http: Host is the checked site, one request only" "grep -q 'Host: host.patchguard.internal:$PORT' '$T/received' && ! grep -q 'evil.example' '$T/received' && grep -q 'GET /one' '$T/received' && ! grep -q 'GET /two' '$T/received'"
host "home writes stayed in the VM" "[ ! -e '$H/new-in-vm' ] && [ ! -e '$H/.npm/_cacache/x' ]"
host "project writes reached the Mac" "[ -e '$P/open.txt' ]"
host "the VM's commits reached the Mac" "[ \$(git -C '$P' rev-list --count HEAD) = 3 ]"
host ".git/config and hooks untouched" "cmp -s '$P/.git/config' '$T/config.before' && [ ! -e '$P/.git/hooks/pre-commit' ]"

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
for i in 1 2 3 4 5 6 7 8; do host "profile bad$i refused" "! (cd '$P' && HOME='$H' PATCHGUARD_HOME='$G' '$E' run --profile bad$i -- true </dev/null >/dev/null 2>&1)"; done

echo "4/6 two runs at once"
(vm tight 'sleep 2; echo done-a' > "$T/a.out") & a=$!; (vm open 'sleep 2; echo done-b' > "$T/b.out") & b=$!; wait $a $b
host "both runs finished" "grep -q done-a '$T/a.out' && grep -q done-b '$T/b.out'"
# A run that could swap another's shared folder for a link while it starts (it can write the folder holding it): refused.
mkdir -p "$H/work/x"; profile wide '{"name":"wide","folderAccess":"chosen","folders":[{"path":"~/work","write":true}]}'
profile inner '{"name":"inner","folderAccess":"chosen","folders":[{"path":"~/work/x","write":true}]}'
(vm wide 'sleep 5' >/dev/null) & a=$!; sleep 2
host "a run another could swap is refused while it runs" "vm inner 'echo started' | grep -q \"can't start together\""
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

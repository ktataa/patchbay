#!/bin/zsh -f
# Patchguard's stand-in for /usr/bin/security, which can't run in the sandbox. It hands its arguments (and its input, for
# -i) to patchguard, outside, which runs the real one for the keychain items the profile opens and refuses the rest.
# zsh's own socket module, so it needs no other program.
export LC_ALL=C
zmodload zsh/net/socket zsh/system || exit 1
in=''
if [[ $1 == -i ]]; then in=$(cat; print -n x); in=${in%x}; fi
zsocket $PATCHGUARD_KEYCHAIN 2>/dev/null || { print -u2 "patchguard: the keychain gatekeeper isn't answering"; exit 1 }
fd=$REPLY
# Request: count, arguments, input length, each ended by a NUL byte; then the input.
{ printf '%s\0' $# "$@" ${#in}; printf '%s' "$in" } >&$fd
# Reply: exit code, output length, error length, one per line; then the output and the error.
reply=''
while sysread -i $fd chunk; do reply+=$chunk; done
exec {fd}>&-
code=${reply%%$'\n'*}; reply=${reply#*$'\n'}
olen=${reply%%$'\n'*}; reply=${reply#*$'\n'}
elen=${reply%%$'\n'*}; reply=${reply#*$'\n'}
print -rn -- "${reply[1,olen]}"
print -rn -u2 -- "${reply[olen+1,olen+elen]}"
exit ${code:-1}

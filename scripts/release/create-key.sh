#!/usr/bin/env bash
# Creates the key that signs every Android release. Run it ONCE (docs/release.md, "Create the signing key").
#   bash scripts/release/create-key.sh [folder]      default folder: ~/neontag-release-key
# Needs only bash and openssl: macOS, Linux, Git Bash on Windows, GitHub Codespaces. Uploads nothing.
set -euo pipefail
umask 077
# Git Bash would turn the "/CN=..." below into a Windows path.
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'

dir=${1:-$HOME/neontag-release-key}
if [ -e "$dir" ]; then
  echo "$dir exists already. A second key would lock every tester out of updates; nothing was changed." >&2
  exit 1
fi
mkdir -p "$(dirname "$dir")"
dir="$(cd "$(dirname "$dir")" && pwd)/$(basename "$dir")"
if (cd "$(dirname "$dir")" && git rev-parse --is-inside-work-tree) >/dev/null 2>&1; then
  echo "$dir is inside a git repository. Choose a folder outside, so that the key can never be committed." >&2
  exit 1
fi

# Work beside the target: the folder with the final name appears only when the key is complete and checked.
tmp=$(mktemp -d "$dir.unfinished-XXXXXX")
finish() {
  status=$?
  if [ -d "$tmp" ]; then
    cd / && rm -rf "$tmp"
    echo "No key was created, and nothing was left behind. Run the command again." >&2
    [ "$status" -ne 0 ] || status=1
  fi
  exit "$status"
}
trap finish EXIT
trap 'exit 130' INT TERM HUP
cd "$tmp"

openssl rand -hex 24 > NEONTAG_KEYSTORE_PASSWORD.txt
# RSA 4096 (Google Play accepts it too), valid for 100 years: the certificate can never be replaced.
openssl req -x509 -newkey rsa:4096 -sha256 -nodes -days 36500 -subj "/CN=NeonTag AR" -keyout key.pem -out cert.pem 2>openssl.log \
  || { cat openssl.log >&2; exit 1; }
openssl pkcs12 -export -name neontag -inkey key.pem -in cert.pem -out neontag-release.p12 -passout file:NEONTAG_KEYSTORE_PASSWORD.txt
openssl base64 -A -in neontag-release.p12 -out NEONTAG_KEYSTORE_BASE64.txt
openssl x509 -in cert.pem -noout -fingerprint -sha256 | sed 's/.*=//; s/://g' | tr 'A-F' 'a-f' > NEONTAG_CERT_SHA256.txt
# Can the text be turned back into a key that the password opens?
openssl base64 -d -A -in NEONTAG_KEYSTORE_BASE64.txt | openssl pkcs12 -nokeys -passin file:NEONTAG_KEYSTORE_PASSWORD.txt 2>/dev/null \
  | openssl x509 -noout -fingerprint -sha256 | sed 's/.*=//; s/://g' | tr 'A-F' 'a-f' | cmp - NEONTAG_CERT_SHA256.txt
rm -f key.pem cert.pem openssl.log
cd /
mv "$tmp" "$dir"

echo "The key is in $dir:"
echo "  NEONTAG_KEYSTORE_BASE64.txt    secret: the key itself, as text"
echo "  NEONTAG_KEYSTORE_PASSWORD.txt  secret: its password"
echo "  NEONTAG_CERT_SHA256.txt        public: the certificate's fingerprint"
echo "  neontag-release.p12            secret: the key as a file, for signing on a computer"
echo "Next: save them on GitHub and in a password manager (docs/release.md), then delete this folder."

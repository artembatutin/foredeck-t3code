#!/bin/zsh
# Builds this checkout and installs it as the one everyday /Applications/Foredeck.app.
#   zsh scripts/fd/install-desktop.sh                 build, then install
#   zsh scripts/fd/install-desktop.sh <foredeck.zip>  install an existing build
#   zsh scripts/fd/install-desktop.sh --restart [--wait <minutes>] [<foredeck.zip>]
#     build while Foredeck runs, wait (30 minutes by default) until no Factory stage runs,
#     quit Foredeck, install and reopen it
# The previous app and any other copy with the same bundle id go to the Trash, so exactly one
# Foredeck stays installed and Launch Services never picks a stale copy for t3code:// links.
set -euo pipefail

APP=/Applications/Foredeck.app
BUNDLE_ID=com.t3tools.t3code
ROOT=${0:A:h:h:h}
STAMP=$(date +%Y%m%d-%H%M%S)
LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister

bundle_id() { /usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$1/Contents/Info.plist" 2>/dev/null || true; }
version() { /usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$1/Contents/Info.plist" 2>/dev/null || true; }
fail() { print -u2 -- "install-desktop: $1"; exit 1; }
restart=0
wait_minutes=30
while (( $# )); do
  case $1 in
    --restart) restart=1; shift ;;
    --wait) (( $# > 1 )) || fail "--wait takes minutes"; wait_minutes=$2; shift 2 ;;
    *) break ;;
  esac
done
to_trash() { mv -- "$1" "$HOME/.Trash/${1:t:r} $STAMP.app" && print -- "Moved ${1:t} to the Trash"; }

executable() { /usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$1/Contents/Info.plist" 2>/dev/null || true; }
# pgrep reads a name as a pattern over its first characters, which misses "Foredeck (Nightly)";
# ps lists each process by its executable's path.
running() {
  local exe=$(executable $1)
  [[ -n $exe ]] && { pgrep -xq -- $exe || ps -axo comm= | grep -Fx -- "$1/Contents/MacOS/$exe" >/dev/null; }
}

# Replacing a running app's files breaks it mid-session, under whatever name it was installed.
refuse_running() {
  for app in /Applications/*.app(N); do
    if [[ $(bundle_id $app) == "$BUNDLE_ID" ]] && running $app; then
      fail "${app:t:r} is running. Quit it (Cmd-Q), then rerun."
    fi
  done
}
any_running() {
  for app in /Applications/*.app(N); do
    if [[ $(bundle_id $app) == "$BUNDLE_ID" ]] && running $app; then return 0; fi
  done
  return 1
}
# --restart builds while the app keeps running and quits it only once the build is ready.
(( restart )) || refuse_running
if [[ -e $APP && $(bundle_id $APP) != "$BUNDLE_ID" ]]; then
  fail "$APP is another app ($(bundle_id $APP)); move it first."
fi

if (( $# )); then
  zip=${1:A}
else
  # Dev origins and credentials must never be baked into an installed build.
  unset VITE_HTTP_URL VITE_WS_URL VITE_DEV_SERVER_URL T3CODE_DEV_AUTH_TOKEN ELECTRON_RUN_AS_NODE
  arch=${$(uname -m):s/x86_64/x64}
  out=$ROOT/release/desktop-$STAMP
  dirty=${$(git -C $ROOT status --porcelain):+ with uncommitted changes}
  print -- "Building $(git -C $ROOT rev-parse --short HEAD)$dirty into $out"
  (cd $ROOT && node scripts/build-desktop-artifact.ts --platform mac --target zip --arch $arch --output-dir $out)
  zip=$(print -r -- $out/*.zip(N[1]))
fi
if [[ ! -f $zip ]]; then fail "no build archive at '$zip'"; fi

if (( restart )); then
  # Quitting interrupts a running Factory stage, so wait for none; the state is read from a copy.
  if ! (cd $ROOT && node scripts/fd/factoryIdle.ts --wait $wait_minutes); then
    print -u2 -- "install-desktop: Foredeck was left running. Install this build later with:"
    print -u2 -- "  zsh ${ROOT}/scripts/fd/install-desktop.sh --restart ${(q)zip}"
    exit 1
  fi
  # The app's own quit, as Cmd-Q would; never a kill.
  if any_running; then
    print -- "Quitting Foredeck"
    osascript -e "tell application id \"$BUNDLE_ID\" to quit" >/dev/null
    for _ in {1..120}; do any_running || break; sleep 1; done
  fi
  refuse_running
fi

stage=${zip:h}/install-ready
rm -rf -- "${stage:?}"
ditto -x -k $zip $stage
# A nightly build's app carries its own name; it installs under the one everyday name all the same.
new=$(print -r -- $stage/*.app(N[1]))
if [[ -z $new ]]; then fail "no app in '$zip'"; fi
if [[ $(bundle_id $new) != "$BUNDLE_ID" ]]; then fail "the build is not $BUNDLE_ID: $(bundle_id $new)"; fi
# macOS keys folder access and Keychain grants to the signature's designated requirement. An
# ad-hoc one is the build's hash, so each install loses them and providers fail with EPERM in
# ~/Documents. A certificate gives a requirement that survives rebuilds; ad-hoc is the fallback.
identity=${FOREDECK_SIGN_IDENTITY:-$(security find-identity -v -p codesigning 2>/dev/null |
  awk '/"(Apple Development|Developer ID Application): /{print $2; exit}')}
if [[ -z $identity ]]; then
  print -u2 -- "install-desktop: no signing certificate; ad-hoc signing, so macOS will ask for folder access again"
  identity=-
fi
codesign --force --deep --timestamp=none --sign $identity $new
codesign --verify --deep --strict $new

# Copy beside the old app first, so a failed copy leaves the installed one untouched.
rm -rf -- /Applications/.Foredeck-installing.app
ditto $new /Applications/.Foredeck-installing.app
for app in /Applications/*.app(N); do
  if [[ $app != "$APP" && $(bundle_id $app) == "$BUNDLE_ID" ]]; then to_trash $app; fi
done
if [[ -e $APP ]]; then to_trash $APP; fi
mv -- /Applications/.Foredeck-installing.app $APP
# A leftover unpacked copy shows up in Spotlight and Launch Services as a second Foredeck.
rm -rf -- "${stage:?}"
$LSREGISTER -f $APP >/dev/null 2>&1 || true
# Launch Services keeps every copy it has seen. A Dock tile tied to a trashed or deleted one
# shows no icon, so forget this checkout's old copies and build stages.
{ $LSREGISTER -dump 2>/dev/null | sed -n 's/^path: *\(.*\.app\) (0x[0-9a-f]*)$/\1/p' |
  grep -E "^($HOME/\.Trash/Foredeck[^/]*|$ROOT/release/.*|.*/t3code-desktop-mac-stage-[^/]*/.*)\.app$" |
  while IFS= read -r stale; do $LSREGISTER -u $stale >/dev/null 2>&1 || true; done } || true

# Keep only the build just installed; the Trash holds the previous app for a rollback.
for dir in $ROOT/release/desktop-*(N/); do
  if [[ $dir != "${zip:h}" ]]; then rm -rf -- "${dir:?}"; fi
done
if (( restart )); then
  open $APP
  print -- "Installed and opened Foredeck $(version $APP) at $APP"
else
  print -- "Installed Foredeck $(version $APP) at $APP. Open it from Finder or: open $APP"
fi

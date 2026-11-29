# The browser every test script launches: BT_TEST_BROWSER, or else the newest Chrome for Testing that
# Playwright installed. Never a system browser. bundled-browser.mjs and bundled_browser.py follow the same rule.
# Source this file and call bt_test_browser, which prints the path or explains on stderr and fails.

# The real path of an absolute path: every link followed, the same answer as realpath in node and Python.
bt_real_path() {
  local path="$1" link dir hops=0
  while [ -L "$path" ]; do
    hops=$((hops + 1)); [ "$hops" -le 40 ] || return 1
    link=$(readlink -- "$path") || return 1
    case "$link" in /*) path="$link" ;; *) path="$(dirname -- "$path")/$link" ;; esac
  done
  dir=$(cd -P -- "$(dirname -- "$path")" 2>/dev/null && pwd -P) || return 1
  printf '%s/%s\n' "${dir%/}" "$(basename -- "$path")"
}

bt_test_browser() {
  local chosen="${BT_TEST_BROWSER:-}" real='' root revision folder name
  local app='Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'
  if [ -n "$chosen" ]; then
    # The real path, so a link into /Applications is refused too; the disk may ignore case, so the match does.
    case "$chosen" in /*) real=$(bt_real_path "$chosen") || real='' ;; esac
    case "$(printf '%s\n%s' "$chosen" "$real" | tr '[:upper:]' '[:lower:]')" in
      */applications/*) ;;
      *) if [ -n "$real" ] && [ -f "$real" ] && [ -x "$real" ]; then printf '%s\n' "$real"; return 0; fi ;;
    esac
    echo 'BT_TEST_BROWSER must be the absolute path of a Chrome for Testing executable outside /Applications.' >&2
    return 1
  fi
  if [ -n "${PLAYWRIGHT_BROWSERS_PATH:-}" ]; then root="$PLAYWRIGHT_BROWSERS_PATH"
  elif [ "$(uname -s)" = Darwin ]; then root="$HOME/Library/Caches/ms-playwright"
  else root="${XDG_CACHE_HOME:-$HOME/.cache}/ms-playwright"
  fi
  for revision in $(for folder in "$root"/chromium-*; do
      revision="${folder##*/chromium-}"
      case "$revision" in ''|*[!0-9]*) ;; *) echo "$revision" ;; esac
    done | sort -rn); do
    folder="$root/chromium-$revision"
    [ -e "$folder/INSTALLATION_COMPLETE" ] || continue
    for name in "chrome-mac-arm64/$app" "chrome-mac-x64/$app" "chrome-mac/$app" \
        chrome-linux64/chrome chrome-linux/chrome chrome-win64/chrome.exe chrome-win/chrome.exe; do
      if [ -f "$folder/$name" ] && [ -x "$folder/$name" ]; then printf '%s\n' "$folder/$name"; return 0; fi
    done
  done
  echo "No test browser found: run \`pnpm --dir web exec playwright install chromium\` to install Playwright's Chrome for Testing, or set BT_TEST_BROWSER to its executable." >&2
  return 1
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then bt_test_browser; fi

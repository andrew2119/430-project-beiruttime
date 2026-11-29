# The browser every test script launches: BT_TEST_BROWSER, or else the newest Chrome for Testing that
# Playwright installed. Never a system browser. bundled-browser.mjs and bundled_browser.py follow the same rule.
# Source this file and call bt_test_browser, which prints the path or explains on stderr and fails.
bt_test_browser() {
  local chosen="${BT_TEST_BROWSER:-}" root revision folder name
  local app='Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'
  if [ -n "$chosen" ]; then
    case "$chosen" in
      */Applications/*) ;;
      /*) if [ -f "$chosen" ] && [ -x "$chosen" ]; then printf '%s\n' "$chosen"; return 0; fi ;;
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

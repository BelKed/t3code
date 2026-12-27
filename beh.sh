#!/usr/bin/env bash
# beh.sh: cloud testuj pre vetvu fix/details-card-stale-pr na 59041f44
SETUP='#!/usr/bin/env bash
# Pripravi cloudovy kontajner pre t3code (fork BelKed/t3code). Spusta sa v koreni repa, opakovane spustenie nevadi.
# Kroky su podla .github/actions/setup-ci-deps a uloh test, test_web a build v ci.yml.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

node_v="$(sed -nE '"'"'s/^ *"node": "([0-9.]+)".*/\1/p'"'"' package.json | head -1)"
pnpm_v="$(sed -nE '"'"'s/.*"packageManager": "pnpm@([0-9.]+).*/\1/p'"'"' package.json)"
vp_v="$(sed -nE '"'"'s/^  vite-plus: ([0-9][^ ]*)$/\1/p'"'"' pnpm-workspace.yaml)"
echo "node $node_v, pnpm $pnpm_v, vite-plus $vp_v"

# Node, pnpm aj vp idu z npm, aby stacil pristup do registra
mkdir -p "$HOME/t3-tools"
npm install --prefix "$HOME/t3-tools" --no-audit --no-fund "node@$node_v" "pnpm@$pnpm_v" "vite-plus@$vp_v"
cat > "$HOME/cloud-env.sh" <<'"'"'X'"'"'
export PATH="$HOME/t3-tools/node_modules/.bin:$PATH"
export CI=true
X
. "$HOME/cloud-env.sh"
vp env off || true

if ! dpkg -s libsecret-1-dev >/dev/null 2>&1; then
  apt-get update -qq || true
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends libsecret-1-dev pkg-config
fi

vp install --frozen-lockfile
vp run --filter @t3tools/desktop ensure:electron

# Chromium presnej verzie, inak ten z obrazu pod cestou, ktoru Playwright v repe caka
if ! timeout 180 node apps/web/node_modules/playwright/cli.js install --only-shell chromium; then
  want="$(node -p "const {createRequire}=require('"'"'module'"'"');const r=createRequire(require('"'"'fs'"'"').realpathSync('"'"'apps/web/node_modules/playwright/package.json'"'"'));r('"'"'playwright-core/browsers.json'"'"').browsers.find(b=>b.name==='"'"'chromium-headless-shell'"'"').revision")"
  have="$(ls -d /opt/pw-browsers/chromium_headless_shell-* | sort -V | tail -1)"
  dst="$HOME/.cache/ms-playwright/chromium_headless_shell-$want"
  mkdir -p "$dst"
  ln -sfn "$have"/* "$dst/"
  touch "$dst/INSTALLATION_COMPLETE"
  echo "POZOR: Chromium $want sa nedal stiahnut, pouzity je $have"
fi
echo "cloud-setup: hotovo, node $(node -v), $(vp --version | head -1)"
'
VETVA=fix/details-card-stale-pr
SHA=59041f44c31f67c1fabfdb7ba7458be4f470d705
RESULT=cloud-vysledok/59041f44-1798371909
CMDS=('vpr check' 'vp run knip:check' 'vp run i18n:check')
WORK="${CLOUD_TESTY_DIR:-/tmp/cloud-testy}"

#!/usr/bin/env bash
# Telo beh.sh pre `cloud testuj`. Hlavičku s SETUP, VETVA, SHA, RESULT, CMDS a WORK
# skladá ~/.agents/bin/cloud a vkladá ho pred tento súbor.

SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
ESC=$'\033'

bez_ansi() {
  LC_ALL=C sed "s/${ESC}\\[[0-9;?]*[A-Za-z]//g"
}

konec_logu() {
  # bez ANSI, posledných 150 riadkov a najviac 20 000 bajtov
  bez_ansi < "$1" | tail -n 150 | tail -c 20000
}

start_beh() {
  mkdir -p "$WORK" || exit 1
  # Atomicky len prvý štart; druhý už nič nespustí.
  if ! mkdir "$WORK/started" 2>/dev/null; then
    exit 0
  fi
  local repo
  repo="$(git rev-parse --show-toplevel 2>/dev/null)" || {
    rmdir "$WORK/started" 2>/dev/null
    echo "cloud: beh.sh nie je v git repozitári" >&2
    exit 1
  }
  REPO="$repo" nohup bash "$SELF" _run >/dev/null 2>&1 </dev/null &
  exit 0
}

zapis_fazu() {
  printf '%s\t%s\t%s\t%s\t%s\n' "$1" "$2" "$3" "$4" "$5" >> "$WORK/fazy.tsv"
}

run_beh() {
  if [ -n "${REPO:-}" ]; then
    cd "$REPO" || exit 0
  fi
  local start end i c skript rc

  start="$(date +%s)"
  if git fetch origin "$VETVA" >"$WORK/checkout.log" 2>&1 && \
     git checkout --detach "$SHA" >>"$WORK/checkout.log" 2>&1; then
    end="$(date +%s)"
    zapis_fazu "git fetch + checkout" 0 "$start" "$end" checkout.log
  else
    end="$(date +%s)"
    zapis_fazu "git fetch + checkout" 1 "$start" "$end" checkout.log
    zapis_a_push
    return 0
  fi

  if [ -n "$SETUP" ]; then
    start="$(date +%s)"
    printf '%s' "$SETUP" > "$WORK/setup.sh"
    bash "$WORK/setup.sh" >"$WORK/setup.log" 2>&1
    rc=$?
    end="$(date +%s)"
    zapis_fazu "príprava prostredia" "$rc" "$start" "$end" setup.log
    if [ "$rc" -ne 0 ]; then
      zapis_a_push
      return 0
    fi
  fi

  # Príkazy idú jeden po druhom; pád jedného nezastaví ďalšie.
  for i in "${!CMDS[@]}"; do
    c="${CMDS[$i]}"
    echo "$(date +%s)" > "$WORK/start_$i"
    if [ -f "$HOME/cloud-env.sh" ]; then
      skript="$(printf '. "$HOME/cloud-env.sh"\n%s' "$c")"
    else
      skript="$c"
    fi
    bash -c "$skript" >"$WORK/cmd_$i.log" 2>&1
    rc=$?
    echo "$(date +%s)" > "$WORK/end_$i"
    echo "$rc" > "$WORK/rc_$i"
  done
  zapis_a_push
}

vysledok_md() {
  local md="$WORK/vysledok.md"
  local meno rc start end log dur stav faza=0 i c nieco=0
  {
    echo "SHA $SHA"
    echo ""
    echo "| príkaz | prešlo alebo padlo | trvanie |"
    echo "| --- | --- | --- |"
    if [ -f "$WORK/fazy.tsv" ]; then
      while IFS=$'\t' read -r meno rc start end log; do
        if [ "$rc" -eq 0 ]; then
          stav="prešlo"
        else
          stav="padlo"
          faza=1
        fi
        dur=$(( end - start ))
        echo "| $meno | $stav | ${dur}s |"
      done < "$WORK/fazy.tsv"
    fi
    for i in "${!CMDS[@]}"; do
      c="${CMDS[$i]//|/\\|}"
      c="${c//[$'\r\n']/ }"
      if [ "$faza" -ne 0 ]; then
        echo "| $c | nespustené | - |"
      elif [ -f "$WORK/rc_$i" ]; then
        rc="$(cat "$WORK/rc_$i")"
        start="$(cat "$WORK/start_$i" 2>/dev/null || echo 0)"
        end="$(cat "$WORK/end_$i" 2>/dev/null || echo "$start")"
        dur=$(( end - start ))
        if [ "$rc" -eq 0 ]; then
          stav="prešlo"
        else
          stav="padlo"
        fi
        echo "| $c | $stav | ${dur}s |"
      else
        echo "| $c | nespustené | - |"
        faza=1
      fi
    done
    echo ""
    echo "## Posledné 150 riadkov logu padnutých"
    if [ -f "$WORK/fazy.tsv" ]; then
      while IFS=$'\t' read -r meno rc start end log; do
        if [ "$rc" -ne 0 ]; then
          nieco=1
          echo ""
          echo "### $meno"
          echo '```'
          if [ -s "$WORK/$log" ]; then
            konec_logu "$WORK/$log"
          else
            echo "(prázdny log)"
          fi
          echo '```'
        fi
      done < "$WORK/fazy.tsv"
    fi
    for i in "${!CMDS[@]}"; do
      if [ -f "$WORK/rc_$i" ] && [ "$(cat "$WORK/rc_$i")" -ne 0 ]; then
        nieco=1
        echo ""
        echo "### ${CMDS[$i]}"
        echo '```'
        if [ -s "$WORK/cmd_$i.log" ]; then
          konec_logu "$WORK/cmd_$i.log"
        else
          echo "(prázdny log)"
        fi
        echo '```'
      fi
    done
    if [ "$nieco" -eq 0 ]; then
      echo ""
      echo "Všetko prešlo."
    fi
  } > "$md"
}

pushni_vysledok() {
  local n=1 chyba="" parent blob strom commit
  while [ "$n" -le 3 ]; do
    chyba=""
    if chyba="$(git fetch -q origin "refs/heads/$RESULT" 2>&1)"; then
      parent="$(git rev-parse FETCH_HEAD 2>/dev/null)"
      blob="$(git hash-object -w "$WORK/vysledok.md" 2>&1)" || chyba="$blob"
      if [ -z "$chyba" ]; then
        strom="$( { git ls-tree "$parent"; printf '100644 blob %s\tvysledok.md\n' "$blob"; } | git mktree 2>&1 )" || chyba="$strom"
      fi
      if [ -z "$chyba" ]; then
        commit="$(git commit-tree "$strom" -p "$parent" -m "vysledok testov" 2>&1)" || chyba="$commit"
      fi
      if [ -z "$chyba" ]; then
        if chyba="$(git push -q origin "$commit:refs/heads/$RESULT" 2>&1)"; then
          touch "$WORK/done"
          return 0
        fi
      fi
    fi
    n=$((n + 1))
    if [ "$n" -le 3 ]; then
      sleep 2
    fi
  done
  printf 'nepodarilo sa pushnúť výsledok na %s: %s\n' "$RESULT" "$(printf '%s' "$chyba" | tr '\n' ' ')" > "$WORK/push-failed"
  return 1
}

zapis_a_push() {
  vysledok_md
  pushni_vysledok
}

cakaj_beh() {
  local end=$(( SECONDS + 540 ))
  while [ "$SECONDS" -lt "$end" ]; do
    if [ -f "$WORK/done" ]; then
      echo "HOTOVO"
      return 0
    fi
    if [ -f "$WORK/push-failed" ]; then
      echo "HOTOVO, push zlyhal: $(tr '\n' ' ' < "$WORK/push-failed")"
      return 0
    fi
    sleep 5
  done
  if [ -f "$WORK/done" ]; then
    echo "HOTOVO"
    return 0
  fi
  if [ -f "$WORK/push-failed" ]; then
    echo "HOTOVO, push zlyhal: $(tr '\n' ' ' < "$WORK/push-failed")"
    return 0
  fi
  local total="${#CMDS[@]}" hotovo=0 first="" i
  for i in "${!CMDS[@]}"; do
    if [ -f "$WORK/rc_$i" ]; then
      hotovo=$((hotovo + 1))
    elif [ -z "$first" ]; then
      first="${CMDS[$i]}"
    fi
  done
  if [ "$total" -gt 0 ] && [ "$hotovo" -ge "$total" ]; then
    first="push vysledku"
  fi
  echo "BEZI ${hotovo}/${total} ${first}"
}

case "${1:-}" in
  start) start_beh ;;
  cakaj) cakaj_beh ;;
  _run) run_beh ;;
esac

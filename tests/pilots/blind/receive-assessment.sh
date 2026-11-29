#!/usr/bin/env bash
set -euo pipefail
stage=$1
work="$PILOT_WORK_DIR/assessment-delivery"
name="$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT-$PILOT_SUBJECT-$PILOT_ARM"
case "$stage" in
  prepare)
    mkdir -m 700 -p "$work"
    openssl req -x509 -newkey rsa:3072 -nodes -days 1 -subj "/CN=$name" \
      -keyout "$work/key.pem" -out "$work/recipient.pem" 2>/dev/null
    chmod 600 "$work/key.pem"
    ;;
  receive)
    cd "$PILOT_DRIVER_CHECKOUT"
    trap 'rm -f "$work/key.pem" "$work/payload.cms" "$work/suite.tgz"' EXIT
    location="tests/pilots/blind/deliveries/$name.b64"
    for _ in $(seq 1 90); do
      if git fetch -q --no-tags --depth=1 origin "$GITHUB_REF" && git cat-file -e "FETCH_HEAD:$location" 2>/dev/null; then
        git show "FETCH_HEAD:$location" | base64 -d > "$work/payload.cms"
        openssl cms -decrypt -binary -inform DER -in "$work/payload.cms" -recip "$work/recipient.pem" -inkey "$work/key.pem" -out "$work/suite.tgz"
        tar xzf "$work/suite.tgz" --no-same-owner -C "$PILOT_DRIVER_CHECKOUT/tests/pilots/blind"
        test -s "$PILOT_DRIVER_CHECKOUT/tests/pilots/blind/$PILOT_SUBJECT/evaluate.sh"
        exit 0
      fi
      sleep 5
    done
    echo 'Assessment input delivery timed out.' >&2
    exit 1
    ;;
  *) exit 2 ;;
esac

#!/bin/sh
# Deploy gov-contracts to c0mpute Apps (run on a box with the c0mpute CLI and
# the owner key, i.e. dev2). State lives in /data (SQLite), snapshotted every
# 30 s and restored on redeploy or failover. Pinned to vienna2 only: with dev2
# allowed too, rendezvous ranked dev2 first for this app id, and dev2 (at its
# max_apps cap, disk under the 20 GiB floor) never started it, so the app sat
# at 0 holders. Add dev2 back once it has a free slot. The Moshpit name
# gov.procurement points at the app id 2ddee88236774fc556e7.
#
# A node at max_apps reports free_mb = 0 and is never picked (placement::fill),
# and standbys count toward max_apps. vienna2 was raised 8 -> 10 for this app.
# Secrets are sealed to the holders that exist AT DEPLOY TIME: after a new
# holder takes a copy, deploy again so it gets them.
#
#   sh deploy/deploy.sh
#
# Secrets come from the logicsrc vault profullstack/gov-contracts--prod and are
# sealed to each holder, by app NAME (secrets set under the app id are never
# sealed by a deploy):
#   c0mpute apps secrets set gov-contracts KEY=value ...
# Needed: C0MPUTE_API_KEY, ANTHROPIC_API_KEY (fallback), OPERATOR_API_KEY,
# OPERATOR_SUBS, COINPAY_OAUTH_CLIENT_ID/_SECRET, COINPAY_X402_KEY, CRAWL_PAY_TO,
# and for one-click submit: C0MPUTE_ACCOUNT_KEY (c0k_ key labeled "gov-contracts
# agent browser"), GOV_COMPANY, GOV_PORTAL_NEW_PASSWORD (GOV_PORTAL_LOGINS optional).
set -eu
cd "$(dirname "$0")/.."

VIENNA2=12D3KooWS4GCJ6c46n3yN6vKTAmQ2Faqx1Yufvkhob6bJxgFtvuX

# Preferred: the image CI pushed to GHCR (.github/workflows/image.yml), pinned by
# digest. Holders pull it from the registry, so dev2 never builds or serves
# chunks (with dev2 under its disk floor, vienna2 logged "could not fetch
# chunk: no holders" and kept the old version).
#   PULL=ghcr.io/profullstack/gov-contracts@sha256:<digest> sh deploy/deploy.sh
# Without PULL it builds here and publishes the image as a site (old path).
SRC="."
if [ -n "${PULL:-}" ]; then SRC="--pull $PULL"; fi

# shellcheck disable=SC2086
exec c0mpute apps deploy $SRC \
  --name gov-contracts \
  --port 8080 \
  --health /health \
  --memory-mb 384 \
  --cpus 0.5 \
  --replicas 2 \
  --state /data \
  --snapshot-secs 30 \
  --wait-secs 300 \
  --host "$VIENNA2"

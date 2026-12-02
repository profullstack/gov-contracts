#!/bin/sh
# Deploy gov-contracts to c0mpute Apps (run on a box with the c0mpute CLI and
# the owner key, i.e. dev2). State lives in /data (SQLite), snapshotted every
# 30 s and restored on redeploy or failover. Primary vienna2, dev2 allowed as
# the second holder. The Moshpit name gov.procurement points at the app id.
#
#   sh deploy/deploy.sh
#
# Secrets come from the logicsrc vault profullstack/gov-contracts--prod and are
# sealed to each holder, by app NAME (secrets set under the app id are never
# sealed by a deploy):
#   c0mpute apps secrets set gov-contracts KEY=value ...
# Needed: C0MPUTE_API_KEY, ANTHROPIC_API_KEY (fallback), OPERATOR_API_KEY,
# OPERATOR_SUBS, COINPAY_OAUTH_CLIENT_ID/_SECRET, COINPAY_X402_KEY, CRAWL_PAY_TO.
set -eu
cd "$(dirname "$0")/.."

DEV2=12D3KooWSFxwveBjrGy4n1Djg3vpQD5aHPCXYCQHZWruffig7P4J
VIENNA2=12D3KooWS4GCJ6c46n3yN6vKTAmQ2Faqx1Yufvkhob6bJxgFtvuX

exec c0mpute apps deploy . \
  --name gov-contracts \
  --port 8080 \
  --health /health \
  --memory-mb 384 \
  --cpus 0.5 \
  --replicas 2 \
  --state /data \
  --snapshot-secs 30 \
  --wait-secs 300 \
  --host "$VIENNA2" \
  --host "$DEV2"

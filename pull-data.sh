#!/bin/bash
###############################################################################
# Pull live game-data + sprite-sheet edits from the PROD data service back
# into this repo, so they can be reviewed and committed to git.
#
# Workflow:
#   1. Editors save changes via the in-browser editor; saves persist to
#      /opt/openrealm-data/{data,sprites} on the prod EC2 box.
#   2. Run `./pull-data.sh` to scp those dirs into this repo's
#      src/main/resources/{data,entity}.
#   3. `git diff` to review, commit what you want.
#
# Deploys are seed-only-if-missing — editor saves survive a redeploy by
# default, so this round-trip is only needed when you want to land live
# edits in version control. To force-push a repo file over a live one,
# ssh to the host and delete the live copy before deploying.
#
# Usage: ./pull-data.sh [host-ip] [ssh-key]
#   defaults: 98.95.5.4   ~/Documents/GitHub/global-compute.net/src/main/resources/gcn.rsa
###############################################################################
set -euo pipefail

PROD_IP="${1:-98.95.5.4}"
SSH_KEY="${2:-${USERPROFILE:-$HOME}/Documents/GitHub/global-compute.net/src/main/resources/gcn.rsa}"
SSH_USER="ec2-user"

REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
LOCAL_DATA="${REPO_DIR}/src/main/resources/data"
LOCAL_SPRITES="${REPO_DIR}/src/main/resources/entity"

if [[ ! -f "${SSH_KEY}" ]]; then
  echo "ERROR: SSH key not found at ${SSH_KEY}"
  echo "       pass the key path as the second argument"
  exit 1
fi

echo "Pulling live game data from ${PROD_IP}..."

# JSONs
scp -q -i "${SSH_KEY}" -o StrictHostKeyChecking=no \
  "${SSH_USER}@${PROD_IP}:/opt/openrealm-data/data/*.json" \
  "${LOCAL_DATA}/"

# Sprite sheets
scp -q -i "${SSH_KEY}" -o StrictHostKeyChecking=no \
  "${SSH_USER}@${PROD_IP}:/opt/openrealm-data/sprites/*.png" \
  "${LOCAL_SPRITES}/"

echo "Done. Review with:"
echo "  cd \"${REPO_DIR}\" && git status"
echo
echo "Then commit + push, then deploy-remote.bat to roll out."

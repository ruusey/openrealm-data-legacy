#!/bin/bash
###############################################################################
# OpenRealm Data Service — Amazon Linux 2023 deployment script
#
# Installs: JDK 17, Maven, MongoDB 7, builds the jar, configures MongoDB
# with authentication, and registers a systemd service.
#
# Usage:
#   chmod +x deploy.sh
#   sudo ./deploy.sh
#
# After running, the service is managed with:
#   sudo systemctl start|stop|restart|status openrealm-data
#
# MongoDB credentials are written to /opt/openrealm-data/env and printed
# at the end. The connection URI is passed to the app via MONGO_URI.
###############################################################################
set -euo pipefail

### ── Require root ──────────────────────────────────────────────────────────
if [[ $EUID -ne 0 ]]; then
  echo "ERROR: Run this script as root (sudo ./deploy.sh)"
  exit 1
fi

### ── Configuration ─────────────────────────────────────────────────────────
APP_NAME="openrealm-data"
APP_DIR="/opt/${APP_NAME}"
DATA_DIR="${APP_DIR}/data"
SPRITES_DIR="${APP_DIR}/sprites"
MONGO_DB="jrealm"
MONGO_PORT=27017
APP_PORT=80

# Generate secure random credentials
MONGO_USER="openrealm_admin"
MONGO_PASS=$(openssl rand -base64 24 | tr -d '/+=' | head -c 32)

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

echo "============================================="
echo " OpenRealm Data — Amazon Linux Deploy"
echo "============================================="

### ── 1. System packages ────────────────────────────────────────────────────
echo "[1/8] Installing system dependencies..."
dnf update -y -q
dnf install -y -q java-17-amazon-corretto-devel git openssl

### ── 2. Maven ──────────────────────────────────────────────────────────────
echo "[2/8] Installing Maven..."
if ! command -v mvn &>/dev/null; then
  MVN_VER="3.9.9"
  MVN_URL="https://archive.apache.org/dist/maven/maven-3/${MVN_VER}/binaries/apache-maven-${MVN_VER}-bin.tar.gz"
  cd /tmp
  curl -fSL -o "apache-maven-${MVN_VER}-bin.tar.gz" "${MVN_URL}"
  tar -xzf "apache-maven-${MVN_VER}-bin.tar.gz" -C /opt
  ln -sf "/opt/apache-maven-${MVN_VER}/bin/mvn" /usr/local/bin/mvn
  rm -f "apache-maven-${MVN_VER}-bin.tar.gz"
  echo "Maven ${MVN_VER} installed."
else
  echo "Maven already installed: $(mvn -version | head -1)"
fi

### ── 3. MongoDB 7 ──────────────────────────────────────────────────────────
echo "[3/8] Installing MongoDB 7..."
if ! command -v mongod &>/dev/null; then
  cat > /etc/yum.repos.d/mongodb-org-7.0.repo <<'REPO'
[mongodb-org-7.0]
name=MongoDB Repository
baseurl=https://repo.mongodb.org/yum/amazon/2023/mongodb-org/7.0/x86_64/
gpgcheck=1
enabled=1
gpgkey=https://pgp.mongodb.com/server-7.0.asc
REPO
  dnf install -y -q mongodb-org
  echo "MongoDB 7 installed."
else
  echo "MongoDB already installed: $(mongod --version | head -1)"
fi

### ── 4. Configure & start MongoDB ──────────────────────────────────────────
echo "[4/8] Configuring MongoDB..."

# Check if MongoDB is already configured with auth by looking for existing env file
if [[ -f "${APP_DIR}/env" ]]; then
  echo "Existing MongoDB credentials found at ${APP_DIR}/env — skipping MongoDB setup."
  echo "Loading existing credentials..."
  source "${APP_DIR}/env"
  # Extract user/pass from existing URI for the summary at the end
  MONGO_PASS=$(echo "${MONGO_URI}" | sed -n 's|mongodb://[^:]*:\([^@]*\)@.*|\1|p')
  systemctl start mongod 2>/dev/null || true
else
  # Back up original config
  cp -n /etc/mongod.conf /etc/mongod.conf.bak 2>/dev/null || true

  cat > /etc/mongod.conf <<MONGOCFG
# OpenRealm MongoDB configuration
systemLog:
  destination: file
  logAppend: true
  path: /var/log/mongodb/mongod.log

storage:
  dbPath: /var/lib/mongo

processManagement:
  timeZoneInfo: /usr/share/zoneinfo

net:
  port: ${MONGO_PORT}
  bindIp: 0.0.0.0

security:
  authorization: enabled
MONGOCFG

  # Start MongoDB without auth first to create the user
  # Temporarily disable auth for user creation
  sed -i 's/authorization: enabled/authorization: disabled/' /etc/mongod.conf

  systemctl daemon-reload
  systemctl enable mongod
  systemctl restart mongod

  # Wait for MongoDB to be ready
  echo "Waiting for MongoDB to start..."
  for i in {1..30}; do
    if mongosh --quiet --eval "db.runCommand({ping:1})" &>/dev/null; then
      break
    fi
    sleep 1
  done

  # Create admin user and app user
  echo "Creating MongoDB users..."
  mongosh --quiet <<MONGOJS
use admin
db.createUser({
  user: "${MONGO_USER}",
  pwd: "${MONGO_PASS}",
  roles: [
    { role: "userAdminAnyDatabase", db: "admin" },
    { role: "readWriteAnyDatabase", db: "admin" },
    { role: "dbAdminAnyDatabase", db: "admin" },
    { role: "clusterMonitor", db: "admin" }
  ]
})

use ${MONGO_DB}
db.createUser({
  user: "${MONGO_USER}",
  pwd: "${MONGO_PASS}",
  roles: [
    { role: "readWrite", db: "${MONGO_DB}" },
    { role: "dbAdmin", db: "${MONGO_DB}" }
  ]
})
MONGOJS

  # Re-enable auth and restart
  sed -i 's/authorization: disabled/authorization: enabled/' /etc/mongod.conf
  systemctl restart mongod

  echo "Waiting for MongoDB (auth mode)..."
  for i in {1..30}; do
    if mongosh --quiet -u "${MONGO_USER}" -p "${MONGO_PASS}" --authenticationDatabase admin --eval "db.runCommand({ping:1})" &>/dev/null; then
      break
    fi
    sleep 1
  done
  echo "MongoDB ready with authentication."
fi

### ── 5. Build the application ──────────────────────────────────────────────
echo "[5/8] Building openrealm-data..."

# Install the openrealm dependency if present alongside this repo
if [[ -d "${SCRIPT_DIR}/../openrealm/pom.xml" ]] || [[ -f "${SCRIPT_DIR}/../openrealm/pom.xml" ]]; then
  echo "  Building openrealm dependency..."
  mvn -B clean install -DskipTests -f "${SCRIPT_DIR}/../openrealm/pom.xml"
fi

# Build the data service
mvn -B clean package -DskipTests -f "${SCRIPT_DIR}/pom.xml"

### ── 6. Install the application ────────────────────────────────────────────
echo "[6/8] Installing application to ${APP_DIR}..."
mkdir -p "${APP_DIR}" "${DATA_DIR}" "${SPRITES_DIR}"

cp "${SCRIPT_DIR}/target/openrealm-data.jar" "${APP_DIR}/${APP_NAME}.jar"

# Seed-only-if-missing: editor saves on the live host are the source of
# truth. Deploys only fill in NEW files (e.g. a brand-new JSON added in
# the repo) but never clobber a file the editor has already touched. To
# force-push a repo file over a live one, delete it on the host first.
echo "  Seeding new game-data files -> ${DATA_DIR}"
cp -n "${SCRIPT_DIR}/src/main/resources/data/"*.json "${DATA_DIR}/" 2>/dev/null || true

echo "  Seeding new sprite sheets -> ${SPRITES_DIR}"
cp -n "${SCRIPT_DIR}/src/main/resources/entity/"*.png "${SPRITES_DIR}/" 2>/dev/null || true

# Build the MONGO_URI
MONGO_URI="mongodb://${MONGO_USER}:${MONGO_PASS}@127.0.0.1:${MONGO_PORT}/${MONGO_DB}?authSource=admin"

# Generate (or preserve) the reload-token shared with game servers. This
# value MUST be copied to /opt/openrealm/env on every game server EC2 box
# (OPENREALM_RELOAD_TOKEN=<same value>) for the Publish button's hot
# reload to work. The block-pattern preserves an existing token across
# redeploys so editors don't get logged out / break in-flight publishes.
RELOAD_TOKEN=""
if grep -q "^OPENREALM_RELOAD_TOKEN=" "${APP_DIR}/env" 2>/dev/null; then
  RELOAD_TOKEN=$(grep "^OPENREALM_RELOAD_TOKEN=" "${APP_DIR}/env" | cut -d= -f2-)
fi
if [[ -z "${RELOAD_TOKEN}" ]]; then
  RELOAD_TOKEN=$(openssl rand -hex 32)
fi

# Write environment file (restricted permissions). The data/sprite dirs
# are surfaced as env vars for clarity; defaults in application.yaml match.
cat > "${APP_DIR}/env" <<ENVFILE
MONGO_URI=${MONGO_URI}
MONGO_HOST=127.0.0.1
OPENREALM_DATA_DIR=${DATA_DIR}
OPENREALM_SPRITES_DIR=${SPRITES_DIR}
OPENREALM_RELOAD_TOKEN=${RELOAD_TOKEN}
# Set OPENREALM_GAME_SERVERS to a comma-separated "name=url" list pointing
# at each game server's /admin/reloadGameData endpoint. Example:
#   OPENREALM_GAME_SERVERS=us-east=http://100.55.103.226:8088/admin/reloadGameData,eu-west=http://51.24.13.231:8088/admin/reloadGameData
OPENREALM_GAME_SERVERS=
ENVFILE

chmod 600 "${APP_DIR}/env"
chown -R root:root "${APP_DIR}"

### ── 7. Systemd service ───────────────────────────────────────────────────
echo "[7/8] Creating systemd service..."
cat > /etc/systemd/system/${APP_NAME}.service <<UNIT
[Unit]
Description=OpenRealm Data Service
After=network.target mongod.service
Requires=mongod.service

[Service]
Type=simple
User=root
Group=root
WorkingDirectory=${APP_DIR}
EnvironmentFile=${APP_DIR}/env
ExecStart=/usr/bin/java -Xms256m -Xmx1024m -jar ${APP_DIR}/${APP_NAME}.jar
Restart=on-failure
RestartSec=10
StandardOutput=journal
StandardError=journal
SyslogIdentifier=${APP_NAME}

# Security hardening: editor saves write to the data/sprite dirs so they
# need to be in ReadWritePaths. ProtectSystem=strict makes everything else
# read-only.
NoNewPrivileges=true
ProtectSystem=strict
PrivateTmp=true
ReadWritePaths=${APP_DIR} ${DATA_DIR} ${SPRITES_DIR}

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable "${APP_NAME}"
systemctl start "${APP_NAME}"

### ── 8. Firewall ───────────────────────────────────────────────────────────
echo "[8/8] Configuring firewall..."

# Open app port and MongoDB port (for remote management)
if command -v firewall-cmd &>/dev/null; then
  firewall-cmd --permanent --add-port=${APP_PORT}/tcp
  firewall-cmd --permanent --add-port=${MONGO_PORT}/tcp
  firewall-cmd --reload
  echo "firewalld rules added."
else
  echo "NOTE: No firewalld found. If using AWS Security Groups, open ports ${APP_PORT} and ${MONGO_PORT}."
fi

### ── Done ──────────────────────────────────────────────────────────────────
echo ""
echo "============================================="
echo " DEPLOYMENT COMPLETE"
echo "============================================="
echo ""
echo " App service:  sudo systemctl status ${APP_NAME}"
echo " App logs:     sudo journalctl -u ${APP_NAME} -f"
echo " App port:     ${APP_PORT}"
echo ""
echo " MongoDB port: ${MONGO_PORT} (exposed for remote access)"
echo " MongoDB user: ${MONGO_USER}"
echo " MongoDB pass: ${MONGO_PASS}"
echo " MongoDB URI:  ${MONGO_URI}"
echo ""
echo " Credentials saved to: ${APP_DIR}/env"
echo ""
echo " Reload token (copy to game servers' /opt/openrealm/env as"
echo "   OPENREALM_RELOAD_TOKEN=<value>, then sudo systemctl restart openrealm):"
echo "   ${RELOAD_TOKEN}"
echo ""
echo " Then set OPENREALM_GAME_SERVERS in ${APP_DIR}/env to point at each"
echo " game server's /admin/reloadGameData endpoint, and restart this service."
echo ""
echo " !! IMPORTANT — AWS Security Groups !!"
echo " You MUST open the following ports in your EC2 Security Group:"
echo "   - TCP ${APP_PORT}   (app API — restrict to your game server IPs)"
echo "   - TCP ${MONGO_PORT} (MongoDB — restrict to your management IP)"
echo ""
echo " To change the MongoDB password later:"
echo "   mongosh -u ${MONGO_USER} -p '<old_pass>' --authenticationDatabase admin"
echo "   use admin"
echo "   db.changeUserPassword('${MONGO_USER}', '<new_pass>')"
echo "   Then update ${APP_DIR}/env and restart:"
echo "   sudo systemctl restart ${APP_NAME}"
echo "============================================="

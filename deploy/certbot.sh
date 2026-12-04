#!/bin/sh
# Let's Encrypt certificates for nginx, with certbot in Docker (webroot method). Run on the server,
# from the Sutra folder, with the stack running:
#   sh deploy/certbot.sh issue your.domain you@example.com    the first certificate
#   sh deploy/certbot.sh renew                                renews when due (daily from cron, DEPLOY.md)
#
# nginx loads the certificate when a visitor connects (see deploy/nginx.conf), as its worker user
# (group 101 in the nginx image). The deploy hook below lets that group read the certificate files;
# certbot keeps the hook and runs it again after every renewal.
set -eu
cd "$(dirname "$0")/.."

dc() { docker compose -f docker-compose.prod.yml "$@"; }
hook='chgrp -R 101 /etc/letsencrypt/live /etc/letsencrypt/archive && chmod -R g+rX /etc/letsencrypt/live /etc/letsencrypt/archive'
usage='usage: sh deploy/certbot.sh issue your.domain you@example.com | renew'

case "${1:-}" in
  issue)
    domain=${2:?$usage}
    email=${3:?$usage}
    dc run --rm certbot certonly --webroot -w /var/www/certbot --cert-name sutra -d "$domain" \
      --email "$email" --agree-tos --no-eff-email --non-interactive --deploy-hook "$hook"
    ;;
  renew)
    dc run --rm certbot renew --quiet --deploy-hook "$hook"
    ;;
  *)
    echo "$usage"
    exit 1
    ;;
esac

# Load the new certificate now (nginx would also find it within the hour on its own).
dc exec -T nginx nginx -s reload

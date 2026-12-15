# syntax=docker/dockerfile:1
#
# Sessionplan: SPA (Vite build) + PHP API in one Apache container.
#
#   docker build -t sessionplan .
#   docker run -p 8080:80 -v sessionplan-data:/var/lib/sessionplan \
#     -e SP_SETUP_TOKEN=… sessionplan
#
# See api/README.md for configuration.

# ── Build the SPA ────────────────────────────────────────────────────────────
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# vite build also mirrors api/ into dist/api (without tests/dev-router).
RUN npm run build

# ── Runtime: PHP 8.3 + Apache ────────────────────────────────────────────────
FROM php:8.3-apache

# pdo_sqlite, fileinfo (MIME check of attachments), openssl and sodium
# (passkey signatures: ES256/RS256 and Ed25519) are part of the official
# image; pdo_mysql is added here.
RUN docker-php-ext-install pdo_mysql \
    && php -m | grep -qi '^pdo_sqlite$' \
    && php -m | grep -qi '^pdo_mysql$' \
    && php -m | grep -qi '^fileinfo$' \
    && php -m | grep -qi '^openssl$' \
    && php -m | grep -qi '^sodium$' \
    && a2enmod rewrite headers expires deflate \
    && mv "$PHP_INI_DIR/php.ini-production" "$PHP_INI_DIR/php.ini" \
    && { \
        echo 'expose_php = Off'; \
        echo 'memory_limit = 128M'; \
        echo '; Attachments: 10 MB per file (SP_ATTACHMENT_MAX_BYTES) plus form overhead;'; \
        echo '; post_max_size must also cover session bodies (2 MB + 64 KB).'; \
        echo 'upload_max_filesize = 12M'; \
        echo 'post_max_size = 16M'; \
        echo 'max_file_uploads = 5'; \
        echo 'max_input_time = 300'; \
        echo 'session.auto_start = 0'; \
    } > "$PHP_INI_DIR/conf.d/sessionplan.ini" \
    && { \
        echo 'ServerTokens Prod'; \
        echo 'ServerSignature Off'; \
        echo '<Directory /var/www/html>'; \
        echo '    Options -Indexes +FollowSymLinks'; \
        echo '    AllowOverride All'; \
        echo '    Require all granted'; \
        echo '</Directory>'; \
    } > /etc/apache2/conf-available/sessionplan.conf \
    && a2enconf sessionplan

# Web root = dist/ (SPA + api/). Data lives outside the web root in a volume.
COPY --from=build --chown=root:root /app/dist/ /var/www/html/

ENV SP_DATA_DIR=/var/lib/sessionplan \
    SP_ENV=production
RUN mkdir -p /var/lib/sessionplan \
    && chown www-data:www-data /var/lib/sessionplan \
    && chmod 0700 /var/lib/sessionplan
VOLUME ["/var/lib/sessionplan"]

EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD php -r '$c = @file_get_contents("http://127.0.0.1/api/auth/state"); exit($c === false ? 1 : 0);'

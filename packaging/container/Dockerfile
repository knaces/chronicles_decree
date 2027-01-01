# syntax=docker/dockerfile:1
# Build from the repository root after dist/linux-amd64/ exists:
#   docker build -f packaging/container/Dockerfile -t chronicles:<version> .
# Consumes the release bundle; deployment wiring only, no product defaults.
FROM debian:bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 10001 chronicles \
    && useradd --system --uid 10001 --gid chronicles --no-create-home --home-dir /var/lib/chronicles --shell /usr/sbin/nologin chronicles \
    && install -d -o chronicles -g chronicles -m 0700 /var/lib/chronicles

WORKDIR /opt/chronicles

COPY dist/linux-amd64/chronicles-decree /opt/chronicles/chronicles-decree
COPY dist/linux-amd64/VERSION /opt/chronicles/VERSION
COPY dist/linux-amd64/LICENSE /opt/chronicles/LICENSE
COPY dist/linux-amd64/THIRD_PARTY_NOTICES.txt /opt/chronicles/THIRD_PARTY_NOTICES.txt
# Named one by one: a folder the program was started in also holds interfaces and
# companion packages of its owner.
COPY dist/linux-amd64/defaults/ /opt/chronicles/defaults/
COPY dist/linux-amd64/themes/nuxtui/ /opt/chronicles/themes/nuxtui/
COPY dist/linux-amd64/companion/package.json dist/linux-amd64/companion/package-lock.json /opt/chronicles/companion/
COPY dist/linux-amd64/companion/dist/ /opt/chronicles/companion/dist/
COPY packaging/container/entrypoint.sh /usr/local/bin/chronicles-entrypoint.sh

RUN chmod 0755 /opt/chronicles/chronicles-decree /usr/local/bin/chronicles-entrypoint.sh \
    && chmod 0644 /opt/chronicles/VERSION /opt/chronicles/LICENSE /opt/chronicles/THIRD_PARTY_NOTICES.txt \
    && chmod -R a+rX /opt/chronicles/defaults /opt/chronicles/themes /opt/chronicles/companion

ENV CHRONICLES_DATA=/var/lib/chronicles \
    CHRONICLES_DEFAULTS=/opt/chronicles/defaults \
    CHRONICLES_THEMES=/opt/chronicles/themes \
    CHRONICLES_LISTEN=0.0.0.0:8080

EXPOSE 8080
VOLUME ["/var/lib/chronicles"]

USER chronicles
ENTRYPOINT ["/usr/local/bin/chronicles-entrypoint.sh"]

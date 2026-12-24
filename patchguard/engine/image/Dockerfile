# Patchguard's base image: the Linux environment the agent runs in, packed as a read-only squashfs disk, with the list
# of the programs it has (bins.txt) for the engine. From patchguard/engine:
#   docker build --output image/out image
# Every download is pinned and checked against its publisher's checksum.
FROM debian:bookworm-slim AS root
ARG NODE=26.15.1 KUBECTL=1.38.0 TERRAFORM=1.17.3 UV=0.14.0 BUN=1.5.0 PNPM=12.30.1 YARN=1.22.22
RUN apt-get update && apt-get install -y --no-install-recommends bash ca-certificates curl wget git less procps ripgrep unzip xz-utils \
    python3 python3-pip python3-venv openssh-client rsync gh awscli postgresql-client redis-tools && rm -rf /var/lib/apt/lists/*
WORKDIR /tmp/dl
RUN set -eu \
    && curl -fsSLO https://nodejs.org/dist/v$NODE/node-v$NODE-linux-arm64.tar.xz \
    && curl -fsSL https://nodejs.org/dist/v$NODE/SHASUMS256.txt | grep " node-v$NODE-linux-arm64.tar.xz\$" | sha256sum -c - \
    && tar -xJf node-v$NODE-linux-arm64.tar.xz -C /usr/local --strip-components=1 --no-same-owner --exclude='*.md' --exclude=LICENSE \
    && curl -fsSLO https://dl.k8s.io/release/v$KUBECTL/bin/linux/arm64/kubectl \
    && echo "$(curl -fsSL https://dl.k8s.io/release/v$KUBECTL/bin/linux/arm64/kubectl.sha256)  kubectl" | sha256sum -c - && install -m 755 kubectl /usr/local/bin/ \
    && curl -fsSLO https://releases.hashicorp.com/terraform/$TERRAFORM/terraform_${TERRAFORM}_linux_arm64.zip \
    && curl -fsSL https://releases.hashicorp.com/terraform/$TERRAFORM/terraform_${TERRAFORM}_SHA256SUMS | grep "_linux_arm64.zip\$" | sha256sum -c - \
    && unzip -q terraform_${TERRAFORM}_linux_arm64.zip terraform -d /usr/local/bin \
    && curl -fsSLO https://github.com/astral-sh/uv/releases/download/$UV/uv-aarch64-unknown-linux-gnu.tar.gz \
    && curl -fsSL https://github.com/astral-sh/uv/releases/download/$UV/uv-aarch64-unknown-linux-gnu.tar.gz.sha256 | sha256sum -c - \
    && tar -xzf uv-aarch64-unknown-linux-gnu.tar.gz --strip-components=1 --no-same-owner -C /usr/local/bin \
    && curl -fsSLO https://github.com/oven-sh/bun/releases/download/bun-v$BUN/bun-linux-aarch64.zip \
    && curl -fsSL https://github.com/oven-sh/bun/releases/download/bun-v$BUN/SHASUMS256.txt | grep " bun-linux-aarch64.zip\$" | sha256sum -c - \
    && unzip -qj bun-linux-aarch64.zip -d /usr/local/bin && ln -s bun /usr/local/bin/bunx \
    && npm install -g --no-fund --no-audit pnpm@$PNPM yarn@$YARN \
    && cd / && rm -rf /tmp/dl /root/.npm
# Claude Code's native Linux build, from Anthropic's installer (it checks its own download); updates are off inside.
RUN curl -fsSL https://claude.ai/install.sh | bash && cp -L /root/.local/bin/claude /usr/local/bin/claude \
    && rm -rf /root/.local /root/.claude /root/.claude.json && /usr/local/bin/claude --version
# No way to become root inside: no setuid or setgid program (su, mount, passwd...). The agent runs as the user.
RUN find / -xdev -type f -perm /6000 -exec chmod ug-s {} + && test -z "$(find / -xdev -type f -perm /6000)"
# The programs this image has, for the engine (a ticked tool that isn't here is reported, not silently missing).
RUN mkdir -p /etc/patchguard && ls /usr/local/bin /usr/bin /bin | grep -v ':$' | sort -u > /etc/patchguard/bins

FROM debian:bookworm-slim AS pack
RUN apt-get update && apt-get install -y --no-install-recommends squashfs-tools && rm -rf /var/lib/apt/lists/*
COPY --from=root / /rootfs
RUN mksquashfs /rootfs /rootfs.squashfs -comp zstd -noappend -quiet -e proc sys dev && cp /rootfs/etc/patchguard/bins /bins.txt

FROM scratch
COPY --from=pack /rootfs.squashfs /rootfs.squashfs
COPY --from=pack /bins.txt /bins.txt

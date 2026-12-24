# Builds Patchguard's guest kernel (arm64 Image) the same way everywhere. From patchguard/engine:
#   docker build --output kernel/out kernel
# Docker is only the build environment: the engine doesn't need it to run.
FROM debian:bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends build-essential bc bison flex libelf-dev libssl-dev \
    xz-utils curl ca-certificates python3 dwarves clang llvm && rm -rf /var/lib/apt/lists/*
ARG KERNEL_VERSION=6.18.71
WORKDIR /build
RUN curl -fsSL https://cdn.kernel.org/pub/linux/kernel/v6.x/linux-${KERNEL_VERSION}.tar.xz | tar -xJ && mv linux-${KERNEL_VERSION} linux
COPY engine.config /build/engine.config
WORKDIR /build/linux
# Every option asked for must end up built in (a dependency missing from engine.config would drop it silently), and
# every option left out must stay out.
RUN make ARCH=arm64 allnoconfig && scripts/kconfig/merge_config.sh -m .config /build/engine.config && make ARCH=arm64 olddefconfig \
    && missing=$(for o in $(grep -o '^CONFIG_[A-Z0-9_]*=y' /build/engine.config | cut -d= -f1); do grep -q "^$o=y" .config || echo $o; done) \
    && if [ -n "$missing" ]; then echo "not built in: $missing"; exit 1; fi \
    && built=$(for o in $(sed -n 's/^# \(CONFIG_[A-Z0-9_]*\) is not set$/\1/p' /build/engine.config); do grep -q "^$o=y" .config && echo $o; done; true) \
    && if [ -n "$built" ]; then echo "built in, though left out: $built"; exit 1; fi
RUN make ARCH=arm64 -j"$(nproc)" Image
# The file guard, compiled for this kernel (its fields are resolved against the kernel's BTF when it is loaded).
COPY guard.bpf.c hooks.expected /build/
# Each hook the guard uses must take its arguments in the order guard.bpf.c reads them: a kernel that moved one fails here.
RUN tr -s ' \t\n' '   ' < include/linux/lsm_hook_defs.h | sed 's/( /(/g' > /tmp/hooks \
    && while read -r h; do grep -qF "$h" /tmp/hooks || { echo "hook changed in this kernel: $h"; exit 1; }; done < /build/hooks.expected
RUN clang -O2 -g -target bpf -Wall -Werror -c /build/guard.bpf.c -o /build/guard.bpf.o

FROM scratch
COPY --from=build /build/linux/arch/arm64/boot/Image /Image
COPY --from=build /build/linux/.config /config
COPY --from=build /build/guard.bpf.o /guard.bpf.o

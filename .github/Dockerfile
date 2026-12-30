FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e

SHELL ["/bin/bash", "-o", "pipefail", "-c"]

ARG SDK_VERSION=7.0.0.39
ARG SDK_BUILD=20261230_003557
ARG SDK_PLATFORM_VERSION=26.0.0
ARG SDK_SHA256=d5f34182fef45a359834f964bb0758e48f22e17ae999b799d823389cdbe1b140
ARG LLAMA_PIN=6184e92c57dcd34de8a3e381d7641a5e75250d5f
ARG JOLT_PIN=e77f175595e64cb44218cc9d9d56fc365ad0e36a

ENV DEBIAN_FRONTEND=noninteractive \
    OHOS_BASE_SDK_HOME=/opt/ohos-sdk \
    VERA_COMMAND_LINE_TOOLS=/tmp/command-line-tools \
    VERA_DEPS_DIR=/opt/vera-deps

# Debian package versions move with security updates; pin the base image digest
# rather than every apt package version.
# hadolint ignore=DL3008
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        git \
        openjdk-17-jre-headless \
        python3 \
        unzip \
    && rm -rf /var/lib/apt/lists/*

# Full OpenHarmony 7.0 Release SDK from the OpenHarmony-7.0-Release branch
# (Master_Version). API 26+ hvigor expects components under the platformVersion
# directory (26.0.0), matching oh-uni-package.json.
RUN set -eux; \
    sdk_dir="/opt/ohos-sdk/${SDK_PLATFORM_VERSION}"; \
    sdk_url="https://cidownload.openharmony.cn/version/Master_Version/OpenHarmony_${SDK_VERSION}/${SDK_BUILD}/version-Master_Version-OpenHarmony_${SDK_VERSION}-${SDK_BUILD}-ohos-sdk-full_7.0-Release.tar.gz"; \
    curl --retry 8 --retry-all-errors --retry-delay 3 -fL "$sdk_url" -o /tmp/sdk.tar.gz; \
    echo "${SDK_SHA256}  /tmp/sdk.tar.gz" | sha256sum -c -; \
    mkdir -p /tmp/sdk "$sdk_dir"; \
    tar -xzf /tmp/sdk.tar.gz -C /tmp/sdk --wildcards 'ohos-sdk/linux/*'; \
    for archive in /tmp/sdk/ohos-sdk/linux/*.zip; do \
        unzip -q "$archive" -d "$sdk_dir"; \
    done; \
    rm -rf /tmp/sdk /tmp/sdk.tar.gz "$sdk_dir/native/docs"; \
    mkdir -p "$sdk_dir/ets/static" "$sdk_dir/ets/dynamic"; \
    for layout in static dynamic; do \
        for component in api arkts kits component build-tools; do \
            ln -s "../${component}" "$sdk_dir/ets/${layout}/${component}"; \
        done; \
    done; \
    cp /usr/share/common-licenses/Apache-2.0 /opt/ohos-sdk/LICENSE; \
    mkdir -p /opt/ohos-sdk/NOTICES; \
    for component in ets js native previewer toolchains; do \
        cp "$sdk_dir/${component}/NOTICE.txt" "/opt/ohos-sdk/NOTICES/${component}-NOTICE.txt"; \
    done

# Pinned native dependency checkouts.
RUN set -eux; \
    mkdir -p /opt/vera-deps; \
    git init -q /opt/vera-deps/llama.cpp; \
    git -C /opt/vera-deps/llama.cpp fetch --depth 1 https://github.com/ggml-org/llama.cpp "${LLAMA_PIN}"; \
    git -C /opt/vera-deps/llama.cpp checkout -q FETCH_HEAD; \
    git init -q /opt/vera-deps/JoltPhysics; \
    git -C /opt/vera-deps/JoltPhysics fetch --depth 1 https://github.com/jrouwe/JoltPhysics "${JOLT_PIN}"; \
    git -C /opt/vera-deps/JoltPhysics checkout -q FETCH_HEAD

# Pinned TypeScript (same version as .github/actions/setup-node), for host
# checks that typecheck against the SDK declarations.
RUN npm install --prefix /opt/vera-tools \
        --no-save --package-lock=false --no-audit --no-fund \
        typescript@5.9.3 \
    && rm -rf /root/.npm

ENV VERA_TYPESCRIPT_PATH=/opt/vera-tools/node_modules/typescript/lib/typescript.js

LABEL org.opencontainers.image.source="https://github.com/egavrin/deal-studio-ohos"

WORKDIR /workspace

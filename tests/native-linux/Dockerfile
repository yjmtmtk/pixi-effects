# Native rendering on Linux without a GPU: Dawn on Mesa's lavapipe (a software Vulkan driver), ffmpeg, Noto CJK.
# Debian trixie: its Mesa 25 lavapipe has the Vulkan features Dawn requires (bookworm's Mesa 22 does not).
# The repository is mounted at /work when it runs (node scripts/native-linux.mjs); node_modules is a volume of its own (Linux binaries).
FROM node:24-trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends mesa-vulkan-drivers libvulkan1 ca-certificates procps && rm -rf /var/lib/apt/lists/*
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
RUN apt-get update && apt-get install -y --no-install-recommends fonts-noto-cjk fonts-liberation && rm -rf /var/lib/apt/lists/*
WORKDIR /work

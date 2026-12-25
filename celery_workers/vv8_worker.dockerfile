# To build run docker build -t visiblev8/vv8-worker:latest -f celery_workers/vv8_worker.dockerfile .
FROM visiblev8/vv8-base:latest

FROM golang:1.27 AS wpr-builder
WORKDIR /tmp/working

RUN git clone https://chromium.googlesource.com/webpagereplay && \
    git -C webpagereplay checkout 74135f6989d25e6d8195a7f995758c82f1750824

WORKDIR /tmp/working/webpagereplay

RUN apt update && apt install -y libbrotli-dev

RUN go build src/wpr.go

FROM python:3.14-trixie

USER root

COPY ./vv8_worker/chromium-build-deps.sh ./
COPY ./vv8_worker/install-build-deps.py ./
RUN chmod -R 775 ./install-build-deps.py

RUN apt-get update && apt install -y lsb-release libnss3-tools;

# Install nodejs, npm (pinned so a new LTS cannot break puppeteer)
RUN curl -fsSL https://deb.nodesource.com/setup_24.x | bash -

# Install chromium dependencies
RUN apt install -y --no-install-recommends nodejs file sudo; \
    ./chromium-build-deps.sh \
        --no-syms \
        --no-arm \
        --no-chromeos-fonts \
        --no-nacl \
        --no-prompt

# Copy chromium with VV8
COPY --from=visiblev8/vv8-base:latest /opt/chromium.org/chromium/ /opt/chromium.org/chromium/
COPY --from=visiblev8/vv8-base:latest /artifacts/ /artifacts/
COPY --from=wpr-builder /tmp/working/webpagereplay/wpr /usr/local/web_page_replay_go
COPY --from=wpr-builder /tmp/working/webpagereplay/wpr_cert.pem /app/wpr_cert.pem
COPY --from=wpr-builder /tmp/working/webpagereplay/ecdsa_cert.pem /app/ecdsa_cert.pem
COPY --from=wpr-builder /tmp/working/webpagereplay/wpr_key.pem /app/wpr_key.pem
COPY --from=wpr-builder /tmp/working/webpagereplay/ecdsa_key.pem /app/ecdsa_key.pem
COPY --from=wpr-builder /tmp/working/webpagereplay/wpr_public_hash.txt /app/wpr_public_hash.txt
RUN mkdir -p /root/.pki/nssdb && certutil -N --empty-password -d sql:/root/.pki/nssdb && /usr/local/web_page_replay_go installroot --https-cert-file=/app/wpr_cert.pem --https-key-file=/app/wpr_key.pem


ENV DISPLAY :99
ENV XDG_CURRENT_DESKTOP XFCE

RUN apt update && \
    apt install -y curl && \
    apt install -y --no-install-recommends xvfb && \
    apt install -y --no-install-recommends xauth && \
    apt install -y libnss3-dev && \
    apt install -y libgbm-dev && \
    apt install -y libasound2-dev && \
    apt install -y --no-install-recommends xfce4 && \
    apt install -y --no-install-recommends xdg-utils && \
    apt-get install -y tigervnc-standalone-server && \
    apt install -y tigervnc-common && \ 
    apt install -y gnome-terminal && \
    apt install -y procps
# Gnome-terminal is for debugging purposes

# Create vv8 user
RUN groupadd -g 1001 -f vv8; \
    useradd -u 1001 -g 1001 -s /bin/bash -m vv8
ENV PATH="${PATH}:/home/vv8/.local/bin"

RUN     git clone --branch v1.4.0 --single-branch https://github.com/novnc/noVNC.git /opt/noVNC; \
        git clone --branch v0.11.0 --single-branch https://github.com/novnc/websockify.git /opt/noVNC/utils/websockify; \
        ln -s /opt/noVNC/vnc.html /opt/noVNC/index.html

WORKDIR /app
RUN chown -R vv8:vv8 /app

USER vv8

# Add working dir to python path
ENV PYTHONPATH "${PYTHONPATH}:/app"

# Move vv8 crawler to app dir
COPY --chown=vv8:vv8 ./vv8_worker/vv8_crawler/package.json ./node/package.json
WORKDIR /app/node
RUN npm install --loglevel verbose
WORKDIR /app

# Install python modules
COPY --chown=vv8:vv8 ./requirements.txt ./requirements.txt
RUN pip install --no-cache-dir --upgrade -r ./requirements.txt

# Copy app
COPY --chown=vv8:vv8 ./vv8_worker ./vv8_worker

COPY ./vv8_worker/entrypoint.sh /entrypoint.sh

# make sure we can run without a UI
ENV DISPLAY :99

ENV DISPLAY=:1 \
    VNC_PORT=5901 \
    NO_VNC_PORT=6901 \
    VNC_COL_DEPTH=32 \
    VNC_RESOLUTION=1920x1080

CMD ["/entrypoint.sh"]

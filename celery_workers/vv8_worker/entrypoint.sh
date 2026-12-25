#!/bin/bash
rm -f /tmp/.X${DISPLAY#:}-lock /tmp/.X11-unix/X${DISPLAY#:}
/opt/noVNC/utils/novnc_proxy --vnc localhost:$VNC_PORT --listen $NO_VNC_PORT &
# Insecure option is needed to accept connections from the docker host.
vncserver $DISPLAY -depth $VNC_COL_DEPTH -geometry $VNC_RESOLUTION -SecurityTypes None -localhost no --I-KNOW-THIS-IS-INSECURE &
# Headful crawls (--no-headless) need X, so celery must not take crawls before the X display is up
for _ in $(seq 60); do
    [ -S /tmp/.X11-unix/X${DISPLAY#:} ] && break
    sleep 0.5
done
[ -S /tmp/.X11-unix/X${DISPLAY#:} ] || { echo "X display $DISPLAY never came up" >&2; exit 1; }
# exec so celery gets SIGTERM on scale down and finishes the running crawl
exec celery -A vv8_worker.app worker -Q crawler -l INFO -c $CELERY_CONCURRENCY -Ofair --max-tasks-per-child 1

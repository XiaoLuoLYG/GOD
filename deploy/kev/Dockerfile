FROM python:3.12-slim

ARG KEV_REVISION=8a7112ba714dabcf36c3ea76c31088f55c023ac6
ENV HF_HOME=/models \
    OMP_NUM_THREADS=2 \
    MKL_NUM_THREADS=2 \
    TOKENIZERS_PARALLELISM=false \
    PYTHONUNBUFFERED=1
RUN pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu "torch==2.8.0+cpu" \
    && pip install --no-cache-dir "kev[serve] @ https://codeload.github.com/jaredpalmer/kev/tar.gz/${KEV_REVISION}" \
    && useradd --create-home --uid 1000 kev \
    && mkdir -p /models && chown kev:kev /models
USER kev
EXPOSE 8009
CMD ["python", "-m", "kev.serve", "--run", "jaredpalmer/kev-0.8b@v1.0", "--device", "cpu", "--host", "0.0.0.0", "--port", "8009"]

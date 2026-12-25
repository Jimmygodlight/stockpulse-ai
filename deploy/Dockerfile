FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 && apt-get clean
WORKDIR /app
COPY requirements.lock .
RUN python -m pip install --no-cache-dir --only-binary=:all: --require-hashes -r requirements.lock \
    && python -m pip check
COPY --chown=65532:65532 v3 ./v3
COPY --chown=65532:65532 forecast ./forecast
COPY --chown=65532:65532 download_history.py refresh.py ./
ENV PYTHONPATH=/app
USER 65532:65532
WORKDIR /tmp
CMD ["python", "/app/refresh.py"]

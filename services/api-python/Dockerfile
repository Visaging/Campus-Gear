# Build from the repository root. CI checks both API Dockerfile paths match.
FROM python:3.12-slim-bookworm
WORKDIR /app
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=/app/services/api-python

COPY services/api-python/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir --disable-pip-version-check -r requirements.txt \
    && pip check && install -d -o 10001 -g 10001 /app/data

COPY services/api/migrations ./services/api/migrations
COPY services/api-python/app ./services/api-python/app
USER 10001:10001
EXPOSE 8080
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8080}"]

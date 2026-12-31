FROM python:3.11-slim

WORKDIR /app

# System deps: tesseract-ocr CLI, libgl1/libgomp1 for OpenCV/ONNX Runtime (RapidOCR)
RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates \
        tesseract-ocr tesseract-ocr-eng \
        libgl1 libglib2.0-0 libgomp1 \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir --upgrade pip \
    && pip install --no-cache-dir -r requirements.txt

COPY . .

ENV PYTHONUNBUFFERED=1
ENV PORT=8080

EXPOSE 8080
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8080"]

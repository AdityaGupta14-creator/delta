# Stage 1: Build the Vite React frontend (relative /api URLs via .env.production)
FROM node:22-alpine AS frontend-builder
WORKDIR /frontend
COPY project-bolt-sb1-5x8hcjvw/project/package*.json ./
RUN npm ci
COPY project-bolt-sb1-5x8hcjvw/project/ ./
RUN npm run build

# Stage 2: FastAPI backend serving API + built frontend dist
FROM python:3.12-slim
WORKDIR /app/backend

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    FRONTEND_DIST=/app/frontend_dist

COPY preflight-backend/backend/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

COPY preflight-backend/backend/ ./
COPY --from=frontend-builder /frontend/dist /app/frontend_dist

EXPOSE 8000
CMD ["sh", "-c", "uvicorn main:app --host 0.0.0.0 --port ${PORT:-8000}"]

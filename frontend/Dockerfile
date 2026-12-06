# syntax=docker/dockerfile:1.7
# Stage 1: Build Vite React static bundle
FROM node:24-bookworm-slim AS builder

WORKDIR /usr/src/app

COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --no-audit --no-fund

COPY . .

ARG REACT_APP_API_URL
ARG REACT_APP_SOCKET_URL
ARG REACT_APP_EKYC_MIRROR_LIVENESS=false
ENV REACT_APP_API_URL=${REACT_APP_API_URL}
ENV REACT_APP_SOCKET_URL=${REACT_APP_SOCKET_URL}
ENV REACT_APP_EKYC_MIRROR_LIVENESS=${REACT_APP_EKYC_MIRROR_LIVENESS}

RUN npm run build

# Stage 2: Serve static bundle via Nginx
FROM nginx:stable-alpine

RUN rm -rf /usr/share/nginx/html/*
COPY --from=builder /usr/src/app/build /usr/share/nginx/html

EXPOSE 80 443

CMD ["nginx", "-g", "daemon off;"]

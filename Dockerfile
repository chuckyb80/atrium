# Atrium: self-hosted build. The server is TypeScript run by tsx.
FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build
# Inside a container, listen on all interfaces so the published port works.
ENV HOST=0.0.0.0 PORT=5180 ATRIUM_DATA=/data/projects NODE_ENV=production
VOLUME /data
EXPOSE 5180
CMD ["npx", "tsx", "server/index.ts"]

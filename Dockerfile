# Atrium: self-hosted build. The server is TypeScript run by tsx.
FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build
ENV PORT=5180 ATRIUM_DATA=/data/projects NODE_ENV=production
VOLUME /data
EXPOSE 5180
CMD ["npx", "tsx", "server/index.ts"]

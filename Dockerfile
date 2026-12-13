FROM node:20-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
RUN npm run build

FROM node:20-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
# tsx stays installed so `docker compose run --rm payday npm run setup:devnet` works in the same image
RUN npm ci --include=dev
COPY --from=build /app/dist ./dist
COPY src ./src
COPY scripts ./scripts
COPY tsconfig.json ./
COPY config ./config
COPY web ./web
EXPOSE 8080
CMD ["npm", "start"]

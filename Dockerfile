# ---- Build stage: full dependency tree (incl. TypeScript) ----
FROM node:22-alpine AS build

WORKDIR /app

COPY package.json package-lock.json* ./
# --ignore-scripts: skip the husky `prepare` hook (no git inside the image)
RUN if [ -f package-lock.json ]; then npm ci --ignore-scripts; else npm install --ignore-scripts; fi

COPY tsconfig.json index.ts ecosystem.config.js ./
COPY src ./src
RUN npm run build

# ---- Runtime stage: production dependencies only, non-root ----
FROM node:22-alpine

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev --ignore-scripts; else npm install --omit=dev --ignore-scripts; fi \
  && npm cache clean --force

COPY --from=build /app/dist ./dist
# dotenv-safe validates the runtime env against .env.example
COPY .env.example ./

USER node

EXPOSE 9547

CMD ["node", "./dist/index.js"]

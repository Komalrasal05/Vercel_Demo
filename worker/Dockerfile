FROM node:24-slim
WORKDIR /app
COPY package*.json ./
RUN npm install
COPY tsconfig.json ./
COPY src ./src
COPY worker ./worker
COPY scripts ./scripts
COPY api ./api
RUN npm run build
CMD ["node", "dist/worker/index.js"]

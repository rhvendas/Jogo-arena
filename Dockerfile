FROM node:20-alpine
WORKDIR /app
COPY server/package*.json ./
RUN npm install --omit=dev
COPY server/ ./
# O servidor serve o cliente de ../client (ver server/index.js)
COPY client/ /client/
ENV PORT=3000
EXPOSE 3000
CMD ["node", "index.js"]

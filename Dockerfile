FROM node:20-alpine
WORKDIR /app
COPY package.json ./
COPY server.js ./
COPY index.html ./
ENV PORT=3000
ENV DATA_FILE=/app/data/panel-data.json
EXPOSE 3000
RUN mkdir -p /app/data
CMD ["node", "server.js"]

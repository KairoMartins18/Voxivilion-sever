FROM node:24-alpine

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY panel ./panel
COPY config.example.json ./

# config.json (opcional), world/ e data/ ficam em /srv: monte o volume persistente da plataforma ali.
# Sem "VOLUME" aqui (a Railway recusa) e rodando como root, porque os volumes da Railway, Fly e Render
# são montados como root e o processo precisa gravar neles.
ENV VOXELION_CONFIG=/srv/config.json NODE_ENV=production
RUN mkdir -p /srv
EXPOSE 7777
STOPSIGNAL SIGTERM
CMD ["node", "src/index.js"]

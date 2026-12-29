# Built from the repository's root (bin/watch-setup.sh deploy)
FROM node:24-alpine
WORKDIR /mono
COPY bin/backup-check.mjs bin/
COPY watch/*.mjs watch/
CMD ["node", "watch/main.mjs"]

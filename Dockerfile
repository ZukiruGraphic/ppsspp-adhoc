FROM node:22-alpine
WORKDIR /app
COPY agent.js ./
ENV NODE_ENV=production
EXPOSE 19323 27312 27313
USER node
CMD ["node", "agent.js"]

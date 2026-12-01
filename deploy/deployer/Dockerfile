FROM docker:26-cli
RUN apk add --no-cache git curl jq
COPY deploy.sh release-paths.sh /
ARG DEPLOYER_REVISION
ENV DEPLOYER_REVISION=$DEPLOYER_REVISION
CMD ["sh", "/deploy.sh"]

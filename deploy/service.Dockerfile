FROM library/rust:1.101.0-bookworm@sha256:2c873f08f668851095c2df73442a1a3097ba696d5a3ad46b05b52b69cf6b2e19 AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock rust-toolchain.toml ./
COPY crates ./crates
RUN cargo +1.101.0 build --release --locked --package convs-service

FROM library/debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c AS runtime
RUN groupadd --system --gid 10001 convs \
    && useradd --system --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin convs \
    && install -d -m 0755 /run/convs-admin /run/convs-runtime /run/convs-worker /run/convs-cursor /run/convs-factor /run/convs-mail \
    && install -d -m 0750 -o 10001 -g 10001 /var/lib/convs/media \
    && touch /var/lib/convs/media/.keep \
    && chown 10001:10001 /var/lib/convs/media/.keep
COPY --from=build /src/target/release/convs /usr/local/bin/convs
USER 10001:10001
ENTRYPOINT ["/usr/local/bin/convs"]
CMD ["api"]

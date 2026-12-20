import ipaddress
import json
from functools import lru_cache
from typing import Annotated, Any, Literal
from urllib.parse import urlsplit

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError

# Sign-ups allowed per client address per hour. Production keeps this limit.
DEFAULT_REGISTER_RATE_LIMIT_PER_HOUR = 10


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        hide_input_in_errors=True,
    )

    app_env: Literal["development", "test", "production"] = "development"
    database_url: SecretStr
    jwt_secret: SecretStr
    jwt_issuer: str = Field(default="chess-api", min_length=1, max_length=200)
    jwt_audience: str = Field(default="chess-web", min_length=1, max_length=200)
    access_token_seconds: int = Field(default=300, ge=30, le=900)
    refresh_token_days: int = Field(default=30, ge=1, le=90)
    bcrypt_rounds: int = Field(default=12, ge=4, le=14)
    cors_origins: list[str] = Field(default_factory=lambda: ["http://localhost:5173"], min_length=1)
    # A rated player absent this long while the opponent stays loses by abandonment.
    forfeit_grace_seconds: int = Field(default=60, ge=1, le=3600)
    # Largest accepted avatar upload. nginx allows 3 MiB for the whole multipart body.
    avatar_max_bytes: int = Field(default=2_097_152, ge=1024, le=3_000_000)
    # The queue stops pairing two accounts after this many rated games between them in
    # the window, so two accounts cannot farm rating. Private rooms and rematches are unrated.
    repeat_pair_limit: int = Field(default=3, ge=1, le=100)
    repeat_pair_window_hours: int = Field(default=24, ge=1, le=720)
    # This many queue games aborted by the same player within the window pause their
    # rated search until the oldest of them leaves the window.
    abort_limit: int = Field(default=3, ge=1, le=100)
    abort_window_minutes: int = Field(default=15, ge=1, le=1440)
    # The disposable e2e stack (compose.e2e.yaml) raises this so browser tests can
    # register many accounts; production rejects any value above the default.
    register_rate_limit_per_hour: int = Field(
        default=DEFAULT_REGISTER_RATE_LIMIT_PER_HOUR, ge=1, le=10_000
    )
    # Proxies (IPs or CIDR networks) whose X-Forwarded-For is honoured. Empty: the
    # client address is the TCP peer and forwarding headers are ignored. A JSON list;
    # an empty value means [] (a blank Render `sync: false` prompt sets "").
    trusted_proxy_ips: Annotated[list[str], NoDecode] = Field(default_factory=list)

    @property
    def secure_cookies(self) -> bool:
        return self.app_env == "production"

    @property
    def refresh_cookie_name(self) -> str:
        return "__Host-chess_refresh" if self.secure_cookies else "chess_refresh"

    @field_validator("jwt_secret")
    @classmethod
    def validate_secret(cls, value: SecretStr) -> SecretStr:
        if len(value.get_secret_value().encode("utf-8")) < 32:
            raise ValueError("JWT_SECRET must contain at least 32 bytes; generate a random secret")
        return value

    @field_validator("database_url")
    @classmethod
    def validate_database_url(cls, value: SecretStr) -> SecretStr:
        try:
            url = make_url(value.get_secret_value())
            if url.drivername in {"postgres", "postgresql"}:
                url = url.set(drivername="postgresql+psycopg")
            if url.drivername != "postgresql+psycopg":
                raise ValueError("Use a PostgreSQL URL with the psycopg driver")
            if not url.host or not url.database or not url.username:
                raise ValueError("Database URL requires host, database, and username")
        except (ArgumentError, ValueError) as exc:
            raise ValueError("Invalid PostgreSQL database URL") from exc
        return SecretStr(url.render_as_string(hide_password=False))

    @field_validator("cors_origins")
    @classmethod
    def validate_origins(cls, origins: list[str]) -> list[str]:
        for origin in origins:
            try:
                parsed = urlsplit(origin)
                port = parsed.port
            except ValueError as exc:
                raise ValueError("Invalid CORS origin") from exc
            if (
                parsed.scheme not in {"http", "https"}
                or not parsed.hostname
                or parsed.username is not None
                or parsed.password is not None
                or parsed.path
                or parsed.query
                or parsed.fragment
                or (port is not None and port < 1)
                or "*" in origin
                or any(character.isspace() for character in origin)
            ):
                raise ValueError("CORS entries must be exact HTTP origins without a path")
        return list(dict.fromkeys(origins))

    @field_validator("trusted_proxy_ips", mode="before")
    @classmethod
    def decode_trusted_proxies(cls, value: Any) -> Any:
        if isinstance(value, str):
            return json.loads(value) if value.strip() else []
        return value

    @field_validator("trusted_proxy_ips")
    @classmethod
    def validate_trusted_proxies(cls, entries: list[str]) -> list[str]:
        networks = []
        for entry in entries:
            try:
                network = ipaddress.ip_network(entry)
            except ValueError as exc:
                raise ValueError("TRUSTED_PROXY_IPS entries must be IPs or CIDR networks") from exc
            if network.prefixlen == 0:
                raise ValueError("TRUSTED_PROXY_IPS must not trust every address")
            networks.append(str(network))
        return networks

    @model_validator(mode="after")
    def validate_production(self) -> "Settings":
        if self.app_env != "test" and self.bcrypt_rounds < 12:
            raise ValueError("bcrypt_rounds must be at least 12 outside tests")
        if self.app_env == "production" and any(
            not origin.startswith("https://") for origin in self.cors_origins
        ):
            raise ValueError("Production CORS origins must use HTTPS")
        # Every key published in this repository (compose, CI, tests) carries one of these,
        # except the throwaway key in scripts/nginx_redeploy_check.sh (it runs this image).
        secret = self.jwt_secret.get_secret_value()
        if self.app_env == "production" and any(
            marker in secret for marker in ("e2e-only", "test-only", "never-use")
        ):
            raise ValueError("JWT_SECRET is a published test key; generate a random secret")
        if (
            self.app_env == "production"
            and self.register_rate_limit_per_hour > DEFAULT_REGISTER_RATE_LIMIT_PER_HOUR
        ):
            raise ValueError(
                "REGISTER_RATE_LIMIT_PER_HOUR cannot be raised above "
                f"{DEFAULT_REGISTER_RATE_LIMIT_PER_HOUR} in production"
            )
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()

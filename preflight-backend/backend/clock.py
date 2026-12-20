"""Deterministic simulated clock and seeded ID/price helpers for reproducible test runs."""
import hashlib
import random


class SimClock:
    """Virtual millisecond clock with deterministic formatted timestamps and zero wall-clock jitter."""

    def __init__(self, seed: int = 42, base_epoch_s: int = 1796083200):
        # 1796083200 = 2026-12-01T00:00:00Z
        self.seed = int(seed)
        self.base_epoch_s = int(base_epoch_s)
        self._now_ms: int = 0
        self._rng = random.Random(self.seed)

    @property
    def now_ms(self) -> int:
        return self._now_ms

    def advance_ms(self, delta_ms: int) -> int:
        if delta_ms > 0:
            self._now_ms += int(delta_ms)
        return self._now_ms

    def advance_seconds(self, seconds: float) -> int:
        ms = max(0, int(round(float(seconds) * 1000)))
        return self.advance_ms(ms)

    def ts_label(self) -> str:
        return f"{self._now_ms / 1000:.2f}s"

    def wall_ts(self) -> str:
        total_s = (self.base_epoch_s + (self._now_ms // 1000)) % 86400
        hh = total_s // 3600
        mm = (total_s % 3600) // 60
        ss = total_s % 60
        return f"{hh:02d}:{mm:02d}:{ss:02d}"

    def iso_ts(self) -> str:
        sec_offset = self._now_ms // 1000
        hh = (sec_offset // 3600) % 24
        mm = (sec_offset % 3600) // 60
        ss = sec_offset % 60
        return f"2026-12-01T{hh:02d}:{mm:02d}:{ss:02d}"

    def next_order_id(self) -> int:
        return self._rng.randint(100_000_000, 999_999_999)

    def jitter_price(self, base_price: float) -> float:
        factor = 1.0 + (self._rng.random() - 0.5) * 0.0006
        return round(float(base_price) * factor, 2)


def derive_run_seed(bot_id: str, code: str, symbol: str, size: int, fault: str, side: str, user_seed: int | None = None) -> int:
    """Derive a deterministic 32-bit integer seed from run inputs + optional user seed."""
    payload = f"{bot_id}|{symbol}|{int(size)}|{fault}|{side}|{user_seed if user_seed is not None else 42}|{code}"
    digest = hashlib.sha256(payload.encode("utf-8", errors="replace")).hexdigest()
    return int(digest[:8], 16)


def derive_run_id(seed: int) -> str:
    digest = hashlib.sha256(f"RUN:{seed}".encode("utf-8")).hexdigest()[:6].upper()
    return f"RUN-{digest}"

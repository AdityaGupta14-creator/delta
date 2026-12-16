"""Pre-order validation checks run before any test execution."""
import delta


def run_prechecks(
    symbol: str,
    size: float,
    side: str,
    contracts: list[str],
    max_size: int,
) -> tuple[list[dict], str | None]:
    """
    Validate size, symbol, side, and best-effort account balance.
    Returns (checks_list, block_reason_or_none).
    """
    checks: list[dict] = []
    block_reasons: list[str] = []

    # 1. Order size: whole contracts only, 1..MAX_SIZE
    size_ok = (
        not isinstance(size, bool)
        and isinstance(size, (int, float))
        and float(size).is_integer()
        and 1 <= int(size) <= max_size
    )
    if size_ok:
        checks.append({
            "id": "size",
            "label": "Order size",
            "status": "pass",
            "detail": f"{int(size)} whole contract(s) within 1..{max_size}.",
        })
    else:
        msg = f"Size {size:g} is not allowed. Delta takes whole contracts, from 1 to {max_size} in this tool."
        checks.append({
            "id": "size",
            "label": "Order size",
            "status": "fail",
            "detail": msg,
        })
        block_reasons.append(msg)

    # 2. Symbol exists on exchange
    product_info = None
    symbol_ok = symbol in contracts
    if symbol_ok:
        try:
            product_info = delta.product(symbol)
        except delta.DeltaError as e:
            symbol_ok = False
            sym_err = f"Could not verify contract {symbol} on exchange: {e}"
            checks.append({
                "id": "symbol",
                "label": "Contract symbol",
                "status": "fail",
                "detail": sym_err,
            })
            block_reasons.append(sym_err)
    if symbol_ok and product_info is not None:
        checks.append({
            "id": "symbol",
            "label": "Contract symbol",
            "status": "pass",
            "detail": f"{symbol} exists on exchange (contract_value={product_info['contract_value']}).",
        })
    elif symbol not in contracts:
        msg = f"Unknown contract '{symbol}'. Allowed contracts: {', '.join(contracts)}."
        checks.append({
            "id": "symbol",
            "label": "Contract symbol",
            "status": "fail",
            "detail": msg,
        })
        block_reasons.append(msg)

    # 3. Side must be buy or sell
    side_norm = str(side or "").strip().lower()
    if side_norm in ("buy", "sell"):
        checks.append({
            "id": "side",
            "label": "Order side",
            "status": "pass",
            "detail": f"Side '{side_norm}' is valid.",
        })
    else:
        msg = f"Invalid order side '{side}'. Must be 'buy' or 'sell'."
        checks.append({
            "id": "side",
            "label": "Order side",
            "status": "fail",
            "detail": msg,
        })
        block_reasons.append(msg)

    # 4. Account balance (best effort: warn if unreadable, never block on unreadable)
    if size_ok and symbol_ok and product_info is not None:
        try:
            price = delta.mark_price(symbol)
            cost = int(size) * float(product_info["contract_value"]) * float(price)
        except delta.DeltaError:
            cost = None
            price = None

        balance = delta.available_balance()
        if balance is None or cost is None:
            checks.append({
                "id": "balance",
                "label": "Account balance",
                "status": "warn",
                "detail": "Account balance could not be read; proceeding with best-effort demo check.",
            })
        elif balance < cost:
            msg = f"Insufficient balance ({balance:.2f}) for estimated order notional {cost:.2f}."
            checks.append({
                "id": "balance",
                "label": "Account balance",
                "status": "fail",
                "detail": msg,
            })
            block_reasons.append(msg)
        else:
            checks.append({
                "id": "balance",
                "label": "Account balance",
                "status": "pass",
                "detail": f"Available balance {balance:.2f} covers estimated order notional {cost:.2f}.",
            })
    else:
        checks.append({
            "id": "balance",
            "label": "Account balance",
            "status": "warn",
            "detail": "Skipped balance check because size or symbol validation failed.",
        })

    return checks, (block_reasons[0] if block_reasons else None)

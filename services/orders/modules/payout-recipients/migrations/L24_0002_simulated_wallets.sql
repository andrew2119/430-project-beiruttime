CREATE TABLE l24_simulated_wallets (
    method text NOT NULL CHECK (method IN ('whish','omt')),
    reference text NOT NULL,
    owner_id uuid NOT NULL,
    token_digest bytea NOT NULL UNIQUE,
    PRIMARY KEY (method, reference)
);

CREATE TABLE l24_simulated_wallet_confirmations (
    challenge_id uuid PRIMARY KEY,
    method text NOT NULL,
    reference text NOT NULL,
    request_digest bytea NOT NULL,
    expires_at timestamptz NOT NULL,
    code text CHECK (code ~ '^[0-9]{6}$'),
    FOREIGN KEY (method, reference) REFERENCES l24_simulated_wallets(method, reference)
);
CREATE INDEX l24_simulated_wallet_inbox ON l24_simulated_wallet_confirmations(method, reference, expires_at DESC);
CREATE INDEX l24_simulated_wallet_expiry ON l24_simulated_wallet_confirmations(expires_at) WHERE code IS NOT NULL;

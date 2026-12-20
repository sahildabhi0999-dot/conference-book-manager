"""Unit tests for the password hashing helpers in app.security."""

from app.security import hash_password, verify_password

PASSWORD = "CorrectHorseBatteryStaple!"
BCRYPT_HASH_PREFIX = "$2"
BCRYPT_HASH_LENGTH = 60
BCRYPT_INPUT_LIMIT_BYTES = 72


def test_hash_is_bcrypt_and_never_the_plaintext() -> None:
    hashed = hash_password(PASSWORD)

    assert hashed != PASSWORD
    assert PASSWORD not in hashed
    assert hashed.startswith(BCRYPT_HASH_PREFIX)
    assert len(hashed) == BCRYPT_HASH_LENGTH


def test_verify_accepts_only_the_exact_password() -> None:
    hashed = hash_password(PASSWORD)

    assert verify_password(PASSWORD, hashed) is True
    assert verify_password("correcthorsebatterystaple!", hashed) is False
    assert verify_password(PASSWORD + " ", hashed) is False
    assert verify_password("", hashed) is False


def test_identical_passwords_hash_differently() -> None:
    assert hash_password(PASSWORD) != hash_password(PASSWORD)


def test_password_longer_than_the_bcrypt_limit_is_fully_covered() -> None:
    """bcrypt ignores bytes past its 72-byte limit; the pre-hash must prevent that.

    A password shorter than 72 bytes sharing the same prefix would collide with plain
    bcrypt. These two inputs exceed the limit, so a prefix collision must not verify.
    """
    long_password = "a" * 100
    nearly_identical = "a" * 99 + "b"

    assert len(long_password.encode()) > BCRYPT_INPUT_LIMIT_BYTES
    hashed = hash_password(long_password)

    assert verify_password(long_password, hashed) is True
    assert verify_password(nearly_identical, hashed) is False


def test_unicode_password_round_trips() -> None:
    password = "p\u00e4ssw\u00f6rd-\u65e5\u672c\u8a9e-\U0001f510"

    assert verify_password(password, hash_password(password)) is True


def test_malformed_stored_hash_is_rejected_instead_of_raising() -> None:
    assert verify_password(PASSWORD, "not-a-bcrypt-hash") is False
    assert verify_password(PASSWORD, "") is False

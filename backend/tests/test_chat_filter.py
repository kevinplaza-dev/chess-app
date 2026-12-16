import pytest

from app.services.chat import clean_text


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("  good game  ", "good game"),
        ("you shit", "you ****"),
        ("SHIT happens", "**** happens"),
        ("Ｓｈｉｔ!", "****!"),
        ("what an ass, really", "what an ***, really"),
        ("Scunthorpe classic assess", "Scunthorpe classic assess"),
        ("<img src=x onerror=alert(1)>", "<img src=x onerror=alert(1)>"),
        ("e\u0301te\u0301", "\u00e9t\u00e9"),
        ("x" * 200, "x" * 200),
        ("😀" * 200, "😀" * 200),
    ],
)
def test_clean_text_masks_whole_words_and_normalises(raw: str, expected: str) -> None:
    assert clean_text(raw) == expected


@pytest.mark.parametrize(
    "raw",
    [
        "",
        "   ",
        "x" * 201,
        "hi\u200bthere",
        "abc\u202edef",
        "tag\U000e0041",
        "private\ue000",
        "line\nbreak",
        "x\u0301\u0302\u0303\u0304",
    ],
)
def test_clean_text_rejects_bad_input(raw: str) -> None:
    with pytest.raises(ValueError):
        clean_text(raw)


def test_three_combining_marks_are_allowed() -> None:
    assert clean_text("x\u0301\u0302\u0303") == "x\u0301\u0302\u0303"

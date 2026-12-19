from app.services.profiles import MAX_PAGE, PAGE_SIZE, page_holding


def test_page_holding_a_position() -> None:
    assert page_holding(1) == 1
    assert page_holding(PAGE_SIZE) == 1
    assert page_holding(PAGE_SIZE + 1) == 2


def test_no_page_past_the_last_page_the_api_serves() -> None:
    last = MAX_PAGE * PAGE_SIZE  # 25,000: the last row on page 1000
    assert page_holding(last) == MAX_PAGE
    assert page_holding(last + 1) is None
    assert page_holding(last + 2) is None

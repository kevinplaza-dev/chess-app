"""Refuse offensive usernames at sign-up, without refusing innocent names that contain one.

Usernames are already limited to a-z, 0-9 and "_". Every rule below also matches repeated
letters ("fuuuck") and digits standing in for letters ("sh1t").

No word list is complete. This stops the obvious names, not a determined person.
"""

import re

from app.services.chat import MASKED_WORDS

# Never innocent: refused anywhere, even split by underscores.
SLURS = ("nigger", "nigga", "niggu", "niqqer", "niqqa", "faggot")

# Refused anywhere between two underscores ("xfuckx").
SWEARS = (
    *("fuck", "phuck", "cunt", "bitch", "biatch", "asshole", "arsehole", "retard"),
    *("shithead", "shitface", "shitbag", "shitty", "shitter", "bullshit", "dogshit", "eatshit"),
    *("dickhead", "mydick", "bigdick", "cocksucker", "mycock", "bigcock", "blowjob", "handjob"),
    *("hitler", "siegheil", "wetback", "raghead", "towelhead", "killyourself", "pedophile"),
)

# Refused only as a whole word, because real names and words contain them:
# Harshit, Yamashita, Dickson, Hancock, Slutsky, grape, raccoon, Nazir, class.
WHOLE_WORDS = MASKED_WORDS | {
    *("nig", "nigg", "nignog", "reggin", "fag", "fagot", "kike", "spic", "chink", "gook"),
    *("coon", "beaner", "paki", "jap", "wog", "tranny", "trannies", "shemale", "nazi", "kkk"),
    *("rape", "rapist", "pedo", "paedo", "kys", "fck", "arse", "dumbass"),
    *("jackass", "cock", "penis", "vagina", "pussy", "cum", "cumshot", "jizz", "dildo"),
    *("porn", "pornhub", "tits", "boobs", "slut", "slutty", "whore", "wank", "wanker"),
}

# Removed before the rules run: innocent text that would otherwise match
# ("gambitchess" contains a swear).
INNOCENT = re.compile(
    r"scunthorpe|maine_?coon|ttler|blatch|retardott|nazl"
    r"|(?:gam|rab|hob|or|ha)bit(?!ch(?:es)?(?:_|$))|bitch(?:ess|amp|eck)"
)

LOOK_ALIKES = {
    **{"a": "a4", "b": "b8", "e": "e3", "g": "g69", "i": "il1", "l": "l1"},
    **{"o": "o0", "s": "s5", "t": "t7", "u": "uv"},
}


def _any_of(words: frozenset[str] | tuple[str, ...], *, allow_doubled: bool = True) -> str:
    """Repeated letters match, dropped ones don't, so "niger" is not a slur.

    Without allow_doubled a single letter matches once or three or more times, because
    doubling it often makes a different word ("rapper", "Jaap").
    """
    patterns = []
    for word in sorted(words):
        pattern = ""
        for run in re.finditer(r"(.)\1*", word):
            letter, count = run[1], len(run[0])
            characters = f"[{LOOK_ALIKES.get(letter, letter)}]"
            if count == 1 and not allow_doubled:
                pattern += f"{characters}(?:{characters}{{2,}})?"
            else:
                pattern += f"{characters}{{{count},}}"
        patterns.append(pattern)
    return "|".join(patterns)


_SLUR = re.compile(_any_of(SLURS))
_SWEAR = re.compile(_any_of(SWEARS))
_WHOLE_SWEAR = re.compile(f"(?:{_any_of(SWEARS)})s?")
_WHOLE_WORD = re.compile(f"x*(?:{_any_of(WHOLE_WORDS, allow_doubled=False)})s?x*")


def _is_whole_word(text: str) -> bool:
    if text.isdigit():
        return False  # "455" is a number, not a word.
    # A final 1 is a number ("pak1"), and so may any other digits at the ends be ("ass99").
    return any(
        _WHOLE_WORD.fullmatch(form) for form in (text.rstrip("1"), text.strip("0123456789"))
    )


def is_offensive(username: str) -> bool:
    text = INNOCENT.sub("-", username.lower())
    if _SLUR.search(text.replace("_", "")):
        return True
    parts = [part for part in re.split(r"[_-]", text) if part]
    if any(_SWEAR.search(part) or _is_whole_word(part) for part in parts):
        return True
    # Words split by underscores must start and end at one, so "push_it" is fine. Milder
    # words also need a one-letter piece ("a_s_s"), so "pen_is_mighty" is fine.
    for start in range(len(parts)):
        for end in range(start + 2, len(parts) + 1):
            pieces = parts[start:end]
            joined = "".join(pieces)
            if _WHOLE_SWEAR.fullmatch(joined.strip("0123456789")):
                return True
            if any(len(piece) == 1 for piece in pieces) and _is_whole_word(joined):
                return True
    return False

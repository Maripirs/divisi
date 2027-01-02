"""The public demo group's dates, which never go stale.

Nobody tends the demo, so stored dates would all be in the past within
weeks. Its lists are dated as they are read instead, by their place in the
list. What is stored doesn't change, and no other group is affected.
"""

import math
from datetime import datetime, timedelta, timezone

from app.core.config import get_settings
from app.core.join_codes import normalize_join_code
from app.db.models import Group

_WEEK = timedelta(weeks=1)


def is_demo_group(group: Group) -> bool:
    code = get_settings().demo_join_code
    return bool(code) and group.join_code == normalize_join_code(code)


def _utc(moment: datetime) -> datetime:
    # SQLite hands back naive datetimes, in UTC.
    return moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc)


def upcoming_dates(group: Group, dates: list[datetime | None]) -> list[datetime | None]:
    """`dates`, soonest first. In the demo they fall one in each of the
    coming weeks, on the weekday and at the time stored. The first is at
    least a day away, so it is upcoming in every time zone."""
    if not is_demo_group(group):
        return dates
    soonest = datetime.now(timezone.utc) + timedelta(days=1)
    return [
        date and _utc(date) + _WEEK * math.ceil((soonest + _WEEK * i - _utc(date)) / _WEEK)
        for i, date in enumerate(dates)
    ]


def past_dates(group: Group, dates: list[datetime]) -> list[datetime]:
    """`dates`, newest first. In the demo they are one week ago, two weeks
    ago, and so on."""
    if not is_demo_group(group):
        return dates
    today = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
    return [today - _WEEK * (i + 1) for i in range(len(dates))]

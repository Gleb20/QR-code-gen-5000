"""Public project input and immutable redirect URL construction."""

import hashlib
import json
import re
from typing import Annotated
from urllib.parse import unquote_plus, urlencode, urlsplit, urlunsplit
from uuid import UUID

from pydantic import AnyHttpUrl, BaseModel, ConfigDict, Field, StringConstraints, TypeAdapter, field_validator

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=180)]
TagText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)]
Key = Annotated[str, StringConstraints(pattern=r'^[A-Za-z][A-Za-z0-9_-]{0,47}$')]


class Input(BaseModel):
    model_config = ConfigDict(extra='forbid')

    @field_validator('*', mode='after', check_fields=False)
    @classmethod
    def no_controls(cls, val):
        if isinstance(val, str) and any(ord(c) < 32 or ord(c) == 127 for c in val):
            raise ValueError('Уберите управляющие символы')
        return val


class Tag(Input):
    label: TagText
    value: TagText


class TagField(Input):
    key: Key
    label: TagText
    options: list[Tag] = Field(default_factory=list, max_length=500)


class CodeInput(Input):
    name: Name
    tags: dict[Key, Tag] = Field(default_factory=dict, max_length=24)


class FieldInput(Input):
    fields: list[TagField] | None = Field(default=None, max_length=24)

    @field_validator('fields')
    @classmethod
    def unique_keys(cls, fields):
        if fields is not None and len({field.key for field in fields}) != len(fields):
            raise ValueError('Имена параметров должны быть уникальными')
        return fields


class ProjectInput(FieldInput):
    name: Name | None = None
    target_url: str | None = None

    @field_validator('target_url')
    @classmethod
    def http_url(cls, value):
        if value is None:
            return value
        if len(value) > 4000 or '\\' in value or any(c.isspace() or ord(c) < 32 for c in value):
            raise ValueError('Укажите полный HTTP(S)-адрес без пробелов')
        if not re.match(r'^https?://[^/?#]', value, re.I):
            raise ValueError('Разрешены только HTTP(S)-адреса')
        url = TypeAdapter(AnyHttpUrl).validate_python(value)
        if url.username or url.password or not url.host:
            raise ValueError('Укажите адрес без учётных данных')
        return str(url)


class Create(ProjectInput):
    name: Name | None = None
    target_url: str
    fields: list[TagField] = Field(default_factory=list, max_length=24)
    codes: list[CodeInput] = Field(default_factory=list, max_length=500)
    request_id: UUID


class AddCodes(FieldInput):
    codes: list[CodeInput] = Field(min_length=1, max_length=500)


class Branch(Input):
    parent_id: str
    key: Key
    field_label: TagText
    values: list[Tag] = Field(min_length=1, max_length=500)


class BranchEdit(Input):
    label: TagText | None = None
    field_label: TagText | None = None
    archived: bool | None = None


class Selection(Input):
    ids: list[str] = Field(min_length=1, max_length=2001)


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def destination(base, tags):
    if not tags:
        return base
    url = urlsplit(base)
    original = [part for part in url.query.split('&') if part and unquote_plus(part.partition('=')[0]) not in tags]
    original.append(urlencode([(key, tag['value']) for key, tag in tags.items()]))
    return urlunsplit((url.scheme, url.netloc, url.path, '&'.join(original), url.fragment))

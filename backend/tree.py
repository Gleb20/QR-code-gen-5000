"""An explicit placement tree. Printed codes keep their immutable ID and URL tags."""

from collections import defaultdict
from secrets import token_urlsafe

from fastapi import HTTPException


def new_node(parent_id=None, key=None, field_label='', label='Без меток', value=None):
    return dict(id=token_urlsafe(9), parent_id=parent_id, key=key, field_label=field_label,
                label=label, value=value, code_id=None, archived=False)


class Tree:
    def __init__(self, nodes=None):
        self.nodes = nodes or [new_node()]
        self.by_id = {n['id']: n for n in self.nodes}
        self.root = next(n for n in self.nodes if n['parent_id'] is None)
        self.by_value = {(n['parent_id'], n['key'], n['value']): n for n in self.nodes}
        self.children = defaultdict(list)
        for n in self.nodes:
            self.children[n['parent_id']].append(n)

    def get(self, node_id):
        if node_id not in self.by_id:
            raise HTTPException(404, 'Ветка не найдена')
        return self.by_id[node_id]

    def path(self, node):
        parts = []
        while node['parent_id'] is not None:
            parts.append(node)
            node = self.by_id[node['parent_id']]
        return parts[::-1]

    def child(self, parent, key, field_label, tag):
        identity = (parent['id'], key, tag['value'])
        if identity in self.by_value:
            return self.by_value[identity]
        node = new_node(parent['id'], key, field_label, tag['label'], tag['value'])
        self.by_value[identity] = node
        self.nodes.append(node)
        self.by_id[node['id']] = node
        self.children[parent['id']].append(node)
        return node

    def attach_existing(self, code, field_order):
        node = self.root
        tags = code['tags']
        keys = [key for key in field_order if key in tags]
        for key in [*keys, *(key for key in tags if key not in keys)]:
            node = self.child(node, key, code['field_labels'].get(key, key), tags[key])
        if node['code_id'] not in (None, code['id']):
            raise ValueError('Two legacy QR codes map to the same placement path')
        node['code_id'] = code['id']

    def walk(self, node=None, ancestors_active=True):
        node = node or self.root
        active = ancestors_active and not node['archived']
        yield node, active
        for child in self.children[node['id']]:
            yield from self.walk(child, active)

    def eligible(self):
        for node, active in self.walk():
            if active and (node is self.root or not any(not ch['archived'] for ch in self.children[node['id']])):
                yield node

    def output(self):
        return [dict(node, active=active) for node, active in self.walk()]

    def scope(self, node_id, exact=False):
        node = self.get(node_id) if node_id is not None else self.root
        if exact:
            return {node['code_id']} if node['code_id'] else set()
        return {n['code_id'] for n, _ in self.walk(node) if n['code_id']}

#!/usr/bin/env bash
set -euo pipefail
tmp="$(mktemp -d)"
server_pid=''
cleanup() { if [[ -n "$server_pid" ]]; then kill "$server_pid" 2>/dev/null || true; fi; rm -rf "$tmp"; }
trap cleanup EXIT
mkdir "$tmp/api"
cp api/{react.php,reactions.php,http.php,reactions.sql} "$tmp/api/"
cat > "$tmp/api/config.php" <<'PHP'
<?php
return ['db' => ['host'=>'127.0.0.1;port=3307', 'name'=>'reactions_test', 'user'=>'root', 'pass'=>'fixture-only']];
PHP
php -r '$pdo=new PDO("mysql:host=127.0.0.1;port=3307;dbname=reactions_test","root","fixture-only",[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]); $pdo->exec(file_get_contents("api/reactions.sql"));'
php -S 127.0.0.1:8123 -t "$tmp" > "$tmp/php.log" 2>&1 &
server_pid=$!
python - <<'PY'
import json, time, urllib.request, urllib.parse, urllib.error
base = 'http://127.0.0.1:8123/api/'
def get(slug):
    with urllib.request.urlopen(base+'reactions.php?'+urllib.parse.urlencode({'slug':slug}), timeout=5) as r:
        return json.load(r)
def batch(slugs):
    with urllib.request.urlopen(base+'reactions.php?'+urllib.parse.urlencode({'slugs':slugs}), timeout=5) as r:
        assert r.headers['Cache-Control'] == 'no-store'
        return json.load(r)
def reject(slugs):
    try:
        batch(slugs)
    except urllib.error.HTTPError as e:
        assert e.code == 400
    else:
        raise AssertionError('invalid batch accepted')
def vote(slug, action, token=None):
    form = {'slug':slug, 'action':action, 'reaction':'toco'}
    if token: form['reader_token'] = token
    with urllib.request.urlopen(base+'react.php', data=urllib.parse.urlencode(form).encode(), timeout=5) as r:
        return json.load(r)
for _ in range(30):
    try:
        assert get('fixture-blog')['readerTokens'] is True
        break
    except OSError:
        time.sleep(.2)
else:
    raise RuntimeError('PHP fixture server did not start')
a='a'*32
b='b'*32
chapter='books/fixture-book/chapter-1'
assert vote('fixture-blog','add')['totals']['toco'] == 1
# A historical vote remains intact and new two browsers on the same IP are distinct.
r=vote('fixture-blog','add',a)
assert r['identity']=='reader-v1' and r['changed'] is True and r['totals']['toco']==2
r=vote('fixture-blog','add',a)
assert r['changed'] is False and r['totals']['toco']==2
assert vote('fixture-blog','add',b)['totals']['toco']==3
assert vote(chapter,'add',a)['totals']['toco']==1
assert get('fixture-blog')['totals']['toco']==3
items = batch('fixture-blog,'+chapter+',absent-public-page')['items']
assert [i['slug'] for i in items] == ['fixture-blog',chapter,'absent-public-page']
assert [i['totals']['toco'] for i in items] == [3,1,0]
assert all(set(i) == {'slug','totals'} and set(i['totals']) == {'toco','sumergirme','personajes','mundo','lugares'} for i in items)
assert len(batch('fixture-blog,fixture-blog')['items']) == 1
reject('')
reject(','.join('post-'+str(i) for i in range(21)))
reject("foo');DROP TABLE reactions_totals;--")
print('PHP batch: contadores públicos, ceros confirmados, límite y validación OK.')
assert vote('fixture-blog','remove',b)['totals']['toco']==2
assert vote('fixture-blog','remove',b)['changed'] is False
assert vote('fixture-blog','remove',a)['totals']['toco']==1
assert vote('fixture-blog','remove')['totals']['toco']==0
assert vote(chapter,'remove',a)['totals']['toco']==0
assert get(chapter)['totals']['toco']==0
print('PHP + MySQL de prueba: votos históricos, dos navegadores/IP, idempotencia, capítulo y retirada OK.')
PY

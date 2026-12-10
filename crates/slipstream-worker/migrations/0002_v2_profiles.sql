-- Slipstream v2: driver profile (country), purchases, richer race rows for history / records.

-- Profile country (ISO alpha-2). New sign-ins get a random one; existing profiles are backfilled below.
ALTER TABLE users ADD COLUMN country TEXT;

-- Purchases / subscriptions, keyed by Twitch login so a row can exist before the first sign-in.
CREATE TABLE IF NOT EXISTS entitlements (
  login TEXT PRIMARY KEY,            -- lower-case Twitch login
  purchased INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
INSERT OR IGNORE INTO entitlements (login, purchased, updated_at) VALUES ('thir13n', 1, CAST(strftime('%s', 'now') AS INTEGER));

-- Which channel a race ran on, and its season (UTC calendar month, `YYYY-MM`).
ALTER TABLE races ADD COLUMN channel TEXT;
ALTER TABLE races ADD COLUMN season TEXT;
UPDATE races SET channel = submitted_by WHERE channel IS NULL;
UPDATE races SET season = strftime('%Y-%m', created_at, 'unixepoch') WHERE season IS NULL;
CREATE INDEX IF NOT EXISTS races_channel ON races(channel);

-- Starting position and the country flown in that race.
ALTER TABLE race_results ADD COLUMN grid INTEGER;
ALTER TABLE race_results ADD COLUMN country TEXT;

-- Backfill a random country for existing profiles (same pool as the app's random pick).
CREATE TABLE country_pool (a2 TEXT PRIMARY KEY);
INSERT INTO country_pool (a2) VALUES ('AD'),('AE'),('AF'),('AG'),('AI'),('AL'),('AM'),('AO'),('AR'),('AS'),('AT'),('AU'),('AW'),('AX'),('AZ'),('BA'),('BB'),('BD'),('BE'),('BF'),('BG'),('BH'),('BI'),('BJ'),('BL'),('BM'),('BN'),('BO'),('BQ'),('BR'),('BS'),('BT'),('BW'),('BY'),('BZ'),('CA'),('CC'),('CD'),('CF'),('CG'),('CH'),('CI'),('CK'),('CL'),('CM'),('CN'),('CO'),('CR'),('CU'),('CV'),('CW'),('CX'),('CY'),('CZ'),('DE'),('DJ'),('DK'),('DM'),('DO'),('DZ'),('EC'),('EE'),('EG'),('EH'),('ER'),('ES'),('ET'),('FI'),('FJ'),('FK'),('FM'),('FO'),('FR'),('GA'),('GB'),('GD'),('GE'),('GF'),('GG'),('GH'),('GI'),('GL'),('GM'),('GN'),('GP'),('GQ'),('GR'),('GT'),('GU'),('GW'),('GY'),('HK'),('HN'),('HR'),('HT'),('HU'),('ID'),('IE'),('IL'),('IM'),('IN'),('IQ'),('IR'),('IS'),('IT'),('JE'),('JM'),('JO'),('JP'),('KE'),('KG'),('KH'),('KI'),('KM'),('KN'),('KP'),('KR'),('KW'),('KY'),('KZ'),('LA'),('LB'),('LC'),('LI'),('LK'),('LR'),('LS'),('LT'),('LU'),('LV'),('LY'),('MA'),('MC'),('MD'),('ME'),('MF'),('MG'),('MH'),('MK'),('ML'),('MM'),('MN'),('MO'),('MP'),('MQ'),('MR'),('MS'),('MT'),('MU'),('MV'),('MW'),('MX'),('MY'),('MZ'),('NA'),('NC'),('NE'),('NF'),('NG'),('NI'),('NL'),('NO'),('NP'),('NR'),('NU'),('NZ'),('OM'),('PA'),('PE'),('PF'),('PG'),('PH'),('PK'),('PL'),('PM'),('PR'),('PS'),('PT'),('PW'),('PY'),('QA'),('RE'),('RO'),('RS'),('RU'),('RW'),('SA'),('SB'),('SC'),('SD'),('SE'),('SG'),('SH'),('SI'),('SJ'),('SK'),('SL'),('SM'),('SN'),('SO'),('SR'),('SS'),('ST'),('SV'),('SX'),('SY'),('SZ'),('TC'),('TD'),('TG'),('TH'),('TJ'),('TK'),('TL'),('TM'),('TN'),('TO'),('TR'),('TT'),('TV'),('TW'),('TZ'),('UA'),('UG'),('US'),('UY'),('UZ'),('VC'),('VE'),('VG'),('VI'),('VN'),('VU'),('WF'),('WS'),('YE'),('YT'),('ZA'),('ZM'),('ZW');
UPDATE users SET country = (SELECT a2 FROM country_pool WHERE length(users.id) > 0 ORDER BY random() LIMIT 1) WHERE country IS NULL;
DROP TABLE country_pool;

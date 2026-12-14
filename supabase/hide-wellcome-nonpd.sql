-- ===========================================================================
-- Narsil — hide Wellcome works whose image is NOT public domain
-- Safe to re-run. Run in the Supabase SQL Editor (any time after schema.sql).
--
-- WHY (App Review 5.2.1, and plain copyright)
-- -------------------------------------------
-- The Wellcome ingest used to query without a licence filter and labelled
-- every work "public-domain". Checked against Wellcome's catalogue API on
-- 2026-12-13, 189 of the 5,061 ingested works are not:
--   in copyright (inc)  150   e.g. 20th-century posters and photographs
--   CC BY 4.0            37   needs attribution the app doesn't show
--   CC BY-NC              2   non-commercial only (the app sells a subscription)
-- They showed a "Public Domain" badge, were free to download and were offered
-- as Master Files. The ingest now asks Wellcome for public-domain images only
-- (narsil-museum-backend/src/museum/wellcome.ts), so they won't come back.
--
-- Hiding (not deleting) keeps likes, saves and comments intact, and every
-- app query already filters `hidden = false`.
-- ===========================================================================

-- The SQL Editor runs without a signed-in admin, and the approval trigger
-- (artwork-approval.sql) only lets admins change `hidden`, so it is paused
-- for this one transaction and switched straight back on.
begin;
alter table public.artworks disable trigger artworks_enforce_approval;

-- In copyright: 150
update public.artworks set hidden = true
 where hidden is distinct from true and id in (
  'wc-a2j9xsmf',
  'wc-a2pp362m',
  'wc-a2qxpeqn',
  'wc-a3d63nrg',
  'wc-a3ee9ths',
  'wc-a3g3kce7',
  'wc-a3tkzgr6',
  'wc-a4rqxazv',
  'wc-a5ffcm85',
  'wc-a5vc864d',
  'wc-a6eg69u8',
  'wc-a6kjtcbw',
  'wc-a6meam8j',
  'wc-a79yz8ms',
  'wc-a7cn5q3z',
  'wc-a7mbezb8',
  'wc-a7t39j23',
  'wc-a8gdb9uf',
  'wc-a8vf8ygj',
  'wc-a9c4vbnd',
  'wc-a9eetsfp',
  'wc-a9rxcapf',
  'wc-aaffvgyr',
  'wc-ab6ngw6r',
  'wc-abfdpsvd',
  'wc-abhxcmzv',
  'wc-ac4e73y9',
  'wc-acaxa58h',
  'wc-acqyn9rc',
  'wc-ad364czv',
  'wc-ad794gvq',
  'wc-adfkt32b',
  'wc-ae4dzshk',
  'wc-ae7zcqew',
  'wc-aedenngz',
  'wc-aee3nqrk',
  'wc-aejq42w6',
  'wc-aeknqtt3',
  'wc-aez85bq6',
  'wc-af32dwev',
  'wc-afajfap6',
  'wc-afds22p5',
  'wc-ag4mw7ef',
  'wc-ag7tkyxz',
  'wc-agn2q7bu',
  'wc-aj9ydvz7',
  'wc-ajt94m93',
  'wc-aktj78c7',
  'wc-aktqsa6h',
  'wc-am6zrp62',
  'wc-aqkbnzvn',
  'wc-ar2pfeft',
  'wc-ascxsd6x',
  'wc-atceb4b9',
  'wc-atgxubnk',
  'wc-awmhyacy',
  'wc-axvn8wkh',
  'wc-az35xy2w',
  'wc-azeacuzs',
  'wc-b2qwjwft',
  'wc-b5s8tbjk',
  'wc-b7bsfabt',
  'wc-b7bts9xr',
  'wc-b8m77c3r',
  'wc-b8t3hmhr',
  'wc-ba429qmc',
  'wc-baqe84pz',
  'wc-baw9vsc3',
  'wc-bbz7bmp8',
  'wc-berb87u3',
  'wc-bettsd6b',
  'wc-bjd2p8gp',
  'wc-bp5wr8qy',
  'wc-brp3wd8p',
  'wc-bsdvmw9z',
  'wc-bsjfxujh',
  'wc-btmrvsvq',
  'wc-bv63u3av',
  'wc-bvbedw8h',
  'wc-bwjj7z5b',
  'wc-bynh83m7',
  'wc-bynyx3r8',
  'wc-c3k5t6r5',
  'wc-c6tqzwmx',
  'wc-c7rsukp2',
  'wc-c9g67zzc',
  'wc-c9m32j5m',
  'wc-c9mxbuus',
  'wc-cc3j5wy9',
  'wc-cdgs5u5k',
  'wc-cffajv4v',
  'wc-cfm7czct',
  'wc-cgrcvc3y',
  'wc-cgrf7m6f',
  'wc-chhka3p8',
  'wc-chjt9r2w',
  'wc-chvqpe4h',
  'wc-cjg7g2p2',
  'wc-cm6knzac',
  'wc-cn8pmk22',
  'wc-cp9uu9gw',
  'wc-cq8jrjuz',
  'wc-cqjmpdg9',
  'wc-cqn3jrpx',
  'wc-cracfah4',
  'wc-csdwk97s',
  'wc-cshnx5x9',
  'wc-cvmkz7gy',
  'wc-cykfxa6d',
  'wc-d238yrxw',
  'wc-d3jmpavj',
  'wc-d484d6nz',
  'wc-d6ewuxkv',
  'wc-d7sarypx',
  'wc-d8gwfcdy',
  'wc-daf2akw2',
  'wc-dauha7um',
  'wc-dazxjsta',
  'wc-db4qeay5',
  'wc-dcrg9k5g',
  'wc-de5uu8t8',
  'wc-de7t7ryg',
  'wc-dekhfxk5',
  'wc-dfg297sx',
  'wc-dgt4udzk',
  'wc-dh3qd4y2',
  'wc-dhh9m3gp',
  'wc-djyk7anp',
  'wc-dkhfbbbd',
  'wc-dky4edcp',
  'wc-dmrfupf8',
  'wc-dn7pac5a',
  'wc-dnd2fq24',
  'wc-dnny83jw',
  'wc-dqw8ghya',
  'wc-dr2yc544',
  'wc-drmfey7e',
  'wc-ds9fnb77',
  'wc-dtfntjgs',
  'wc-dv7j987z',
  'wc-dyvrxjnc',
  'wc-dz9nm8ve',
  'wc-dznp38v8',
  'wc-e44qjmuj',
  'wc-e7xb4xzf',
  'wc-e88ubdv6',
  'wc-eahmh9qx',
  'wc-edfqgg26',
  'wc-efk3m4ye',
  'wc-emf7thts'
 );

-- CC BY 4.0: 37
update public.artworks set hidden = true
 where hidden is distinct from true and id in (
  'wc-a3aznbtn',
  'wc-a8v7fz3v',
  'wc-a9zyrnjr',
  'wc-aaa95ybe',
  'wc-aaq6ycu5',
  'wc-aavhsmqs',
  'wc-abynr9zk',
  'wc-admvza3x',
  'wc-adr65zdd',
  'wc-aemm5xdk',
  'wc-afjhyttm',
  'wc-ag2722p3',
  'wc-agpx4fbv',
  'wc-b25mqmwd',
  'wc-b5auhew2',
  'wc-b9g2pskh',
  'wc-bn7qb4as',
  'wc-bsjrvcs2',
  'wc-bst84389',
  'wc-bts9f5qw',
  'wc-buhc6gwt',
  'wc-c4zj63fx',
  'wc-c7humus7',
  'wc-cakd88sy',
  'wc-cfe3crxw',
  'wc-cv9bhtat',
  'wc-d3nhm2nw',
  'wc-d58dc6sx',
  'wc-dcehg62w',
  'wc-dqer62rr',
  'wc-drmbu86x',
  'wc-dyt29cbk',
  'wc-e6uc6z7e',
  'wc-ear4rpzn',
  'wc-eb2ymufy',
  'wc-ejpr45uw',
  'wc-emkqru7c'
 );

-- CC BY-NC: 2
update public.artworks set hidden = true
 where hidden is distinct from true and id in (
  'wc-a3f2k6zv',
  'wc-a7aknhfj'
 );

alter table public.artworks enable trigger artworks_enforce_approval;
commit;

-- Check: expect 0.
-- select count(*) from public.artworks where hidden = false and id in (<the ids above>);

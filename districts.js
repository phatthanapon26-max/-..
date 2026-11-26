(function (root) {
  'use strict';

  const KASET = 'เกษตรสมบูรณ์';
  const PHU = 'ภูเขียว';
  // Local reference: tambonbanhun.go.th/personnel?dpm=10 and nong-toom.go.th/condition-2.
  const reference = [
    [KASET, ['บ้านนาไฮ', 'บ้านตลาด', 'บ้านดอนนกเอี้ยงเก่า', 'บ้านนกเอี้ยงเก่า', 'บ้านโสกคลอง', 'บ้านดอนมะค่าง']],
    [PHU, ['บ้านโนนเสลา', 'บ้านหนองเมย', 'บ้านหนองหญ้าข้าวนก', 'บ้านหนองหญ้ารังกา', 'บ้านจำปาทอง', 'บ้านประชาสามัคคี']]
  ];
  const key = value => String(value || '').normalize('NFC').replace(/[\s\-–]/g, '').replace(/^บ้าน/, '');
  const districtName = value => String(value || '').normalize('NFC').trim().replace(/^(?:อำเภอ\s*|อ\.\s*)/, '').replace(/\s+/g, ' ').trim();
  const isNai = value => /^นาไฮ(?:หมู่(?:ที่)?[0-9๐-๙]+)?$/.test(key(value));
  const directory = new Map(reference.flatMap(([district, names]) => names.map(name => [key(name), district])));

  function findVillage(villages, name) {
    const normalized = key(name);
    return normalized ? villages.find(village => key(village.name) === normalized) : undefined;
  }

  function resolve(villages, name) {
    if (isNai(name)) return KASET;
    const saved = findVillage(villages, name);
    return districtName(saved?.district) || directory.get(key(name)) || '';
  }

  function districtFor(villages, row) {
    if (row.area === 'nai') return KASET;
    const name = row.village || villages.find(village => village.id === row.villageId)?.name;
    return resolve(villages, name);
  }

  function matches(villages, row, region, extraDistrict = '') {
    if (region === 'nai' || region === 'other') return row.area === region;
    if (row.area !== 'other') return false;
    const district = districtFor(villages, row);
    return district === (region === 'kaset' ? KASET : region === 'phu' ? PHU : extraDistrict);
  }

  const api = { KASET, PHU, key, districtName, isNai, findVillage, resolve, districtFor, matches,
    names: reference.flatMap(([, names]) => names) };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FreshyDistricts = api;
})(typeof window !== 'undefined' ? window : globalThis);

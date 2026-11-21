import { PrismaClient, Role } from '@prisma/client';

const prisma = new PrismaClient();

const DISTRICT_ID = 'd_central';
const CENTRE_ID = 'c_anika';

const users = [
  { id: 'u_anika', name: 'Anika', role: Role.CENTRE, districtId: DISTRICT_ID, centreId: CENTRE_ID },
  { id: 'u_dev', name: 'Dev', role: Role.DISTRICT_OFFICER, districtId: DISTRICT_ID, centreId: null },
  { id: 'u_meera', name: 'Meera', role: Role.DISTRICT_OFFICER, districtId: DISTRICT_ID, centreId: null },
  { id: 'u_kabir', name: 'Kabir', role: Role.DISTRICT_OFFICER, districtId: DISTRICT_ID, centreId: null },
  { id: 'u_neha', name: 'Neha', role: Role.QUALITY, districtId: null, centreId: null },
  { id: 'u_farah', name: 'Farah', role: Role.STATE, districtId: null, centreId: null },
];

async function main() {
  await prisma.district.upsert({
    where: { id: DISTRICT_ID },
    update: {},
    create: { id: DISTRICT_ID, name: 'Central District' },
  });
  await prisma.centre.upsert({
    where: { id: CENTRE_ID },
    update: {},
    create: { id: CENTRE_ID, name: 'Anika Training Centre', districtId: DISTRICT_ID },
  });
  for (const u of users) {
    await prisma.user.upsert({ where: { id: u.id }, update: {}, create: u });
  }
  console.log('seed complete');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
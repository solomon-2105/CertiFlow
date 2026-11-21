const fs = require('fs');
const path = require('path');

const phone = (i) => `+91987651${String(i).padStart(4, '0')}`;
const header = 'name,phone,score';

function build(n) {
  const lines = [header];
  for (let i = 1; i <= n; i++) lines.push(`Candidate ${i},${phone(i)},${50 + (i % 50)}`);
  return lines.join('\n') + '\n';
}

fs.writeFileSync(path.join(__dirname, 'good-60.csv'), build(60));
fs.writeFileSync(path.join(__dirname, 'good-5.csv'), build(5));
fs.writeFileSync(
  path.join(__dirname, 'bad-rows.csv'),
  [
    header,
    'Asha,+919876510001,80',
    ',+919876510002,70',
    'Ravi,12345,70',
    'Meena,+919876510001,60',
    'Kiran,+919876510005,150',
  ].join('\n') + '\n',
);
console.log('samples written');
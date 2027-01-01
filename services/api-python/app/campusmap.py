"""Chandigarh University, Gharuan (Mohali) — OpenStreetMap coordinates."""

from fastapi import APIRouter

router = APIRouter()

_BUILDINGS = (
    ('b-gate-1', 'Gate 1 (Main Entrance)', 'landmark', 30.7716519, 76.5797157,
     'Primary entrance to Chandigarh University campus on NH-05.',
     'ID card check is enforced at peak hours', 'Auto & bus stand is right outside'),
    ('b-a1', 'Block A1', 'academics', 30.7717247, 76.5783692,
     'Academic Block A1 near the main entrance plaza.',
     'Ground floor has the exam notice board', 'Closest academic block to Gate 1'),
    ('b-a2', 'Block A2', 'academics', 30.7696951, 76.5794440,
     'Academic Block A2 with lecture halls and department offices.',
     'Use the side staircase during 11am rush', 'Near Fountain Park walkway'),
    ('b-a3', 'Block A3', 'academics', 30.7689424, 76.5787112,
     'Academic Block A3 housing engineering classrooms and labs.',
     'Walk straight west toward B-blocks', 'Quiet study corners on upper floors'),
    ('b-b1', 'Block B1', 'academics', 30.7697852, 76.5758372,
     'Central B-series academic block with lecture halls and faculty cabins.',
     'Labs are on floors 2 and 3', 'Connected to B2 and B3 corridors'),
    ('b-b2', 'Block B2', 'academics', 30.7690952, 76.5758725,
     'Academic Block B2 between B1 and B3.',
     'Faculty cabins line the top corridor', 'Quick shortcut to workshops'),
    ('b-b3', 'Block B3', 'academics', 30.7687547, 76.5759107,
     'Academic Block B3 near the workshops area.',
     'Directly east of B4', 'Peak crowd between periods'),
    ('b-c1', 'Block C1', 'academics', 30.7669586, 76.5762127,
     'Academic Block C1 on the southern side of the academic spine.',
     'Close to Tagore Hostel', 'Check room numbers before climbing'),
    ('b-d6-library', 'Block D6 (Star Library)', 'study', 30.7715193, 76.5694573,
     'Star Library in Block D6 — reading halls, book stacks and quiet study zones.',
     'Fills up fast in exam weeks — arrive early', 'Carry your student ID for entry'),
    ('b-hr-cafe', 'HR Cafe', 'food', 30.7712358, 76.5702397,
     'Popular campus cafe near the D-blocks for snacks, coffee and quick meals.',
     'Peak rush is 1pm–2pm', 'Great hangout between D-block lectures'),
    ('b-fountain-park', 'Fountain Park', 'landmark', 30.7697293, 76.5773718,
     'Central green park and plaza near the A and B blocks.',
     'Common meetup spot between classes', 'Shaded benches on the north edge'),
    ('b-sports', 'Sports Complex', 'sports', 30.7686843, 76.5689825,
     'Outdoor grounds, courts and indoor sports complex on the west side.',
     'Track is open till late evening', 'Indoor gym needs a student ID card'),
    ('b-sbi', 'State Bank of India (SBI)', 'admin', 30.7707072, 76.5764588,
     'On-campus SBI branch and ATM near the central walkway.',
     'ATM queue peaks around lunch', 'Banking hours are 10am–4pm weekdays'),
    ('b-hostels-nc', 'NC Hostel Blocks (1–6)', 'residence', 30.76429, 76.57445,
     'Student residence blocks NC 1 through NC 6 on the south campus.',
     'Zakir A–D hostels are immediately west', 'Mess timings: 7:30am, 1pm, 8pm'),
)


@router.get('/campus/buildings')
def catalog_json() -> dict:
    return {
        'campus': 'Chandigarh University',
        'center': {'lat': 30.7687, 'lng': 76.5765},
        'buildings': [
            {'id': key, 'name': name, 'category': category, 'lat': lat, 'lng': lng,
             'description': description, 'tips': [tip1, tip2]}
            for key, name, category, lat, lng, description, tip1, tip2 in _BUILDINGS
        ],
    }

"""Opportunity Radar catalog and the stable IDs used by existing student data."""

from typing import NamedTuple


class Opportunity(NamedTuple):
    id: str
    title: str
    description: str
    opportunity_type: str
    source_url: str
    deadline: str
    min_cgpa: float = 0.0
    eligible_branches: str = 'ALL'
    eligible_years: str = '1,2,3,4'


CATALOG = [
    Opportunity('opp-sih-2027', 'Smart India Hackathon 2027',
                'National-level hackathon by the Ministry of Education — build real problem statements with your team.',
                'hackathon', 'https://sih.gov.in', '2027-03-15'),
    Opportunity('opp-gsoc-2027', 'Google Summer of Code 2027',
                'Paid open-source fellowship — contribute to a real project with a mentor over the summer.',
                'fellowship', 'https://summerofcode.withgoogle.com', '2027-04-02'),
    Opportunity('opp-internshala-web', 'Web Development Internship (Work from Home)',
                'Remote internship on Internshala — React/Node projects with a stipend.',
                'internship', 'https://internshala.com', '2027-01-31', 0.0, 'CSE,IT,ECE', '2,3,4'),
    Opportunity('opp-flipkart-grid', 'Flipkart GRiD 7.0',
                'Flagship engineering challenge from Flipkart — software track with internship/PPO rewards.',
                'hackathon', 'https://www.flipkartcareers.com', '2027-02-10', 6.5, 'CSE,IT,ECE', '2,3,4'),
    Opportunity('opp-reliance-scholarship', 'Reliance Foundation Undergraduate Scholarship',
                'Merit-cum-means scholarship up to Rs 2 lakh for first-year undergraduates.',
                'scholarship', 'https://www.scholarships.reliancefoundation.org', '2027-02-28', 8.0, 'ALL', '1'),
    Opportunity('opp-nsp', 'National Scholarship Portal (NSP)',
                'Government of India scholarships — one portal for central and state schemes.',
                'scholarship', 'https://scholarships.gov.in', '2027-01-15'),
    Opportunity('opp-mlsa', 'Microsoft Learn Student Ambassadors',
                'Campus ambassador program — host tech events, get Azure credits and certifications.',
                'fellowship', 'https://mvp.microsoft.com/studentambassadors', '2027-06-30'),
    Opportunity('opp-hackerearth', 'HackerEarth Hiring Challenge',
                'Online coding challenges with direct interview calls from hiring companies.',
                'internship', 'https://www.hackerearth.com/challenges/', '2027-01-20', 0.0, 'CSE,IT', '3,4'),
    Opportunity('opp-google-step-2027', 'Google STEP Internship 2027',
                'Student Training in Engineering Program — a 10-12 week paid internship for early-year CS students with mentorship.',
                'internship', 'https://www.google.com/about/careers/applications/students/', '2027-01-25', 7.5, 'CSE,IT,ECE', '2,3'),
    Opportunity('opp-microsoft-intern-2027', 'Microsoft SWE Internship (India)',
                'Summer software engineering internship across Azure, Office and AI teams — strong DSA + one project expected.',
                'internship', 'https://careers.microsoft.com/v2/global/en/students', '2027-02-20', 7.0, 'CSE,IT,ECE', '3,4'),
    Opportunity('opp-uber-hacktag-2027', 'Uber HackTag 2027',
                'Team hackathon from Uber India — build on real mobility problem statements and interview for internships.',
                'hackathon', 'https://www.uber.com/us/en/careers/teams/university/', '2027-02-15', 6.0, 'CSE,IT,ECE', '2,3,4'),
    Opportunity('opp-adobe-scholarship-2027', 'Adobe Women-in-Tech Scholarship',
                'Global scholarship for women students in computing — covers tuition plus a summer mentorship with Adobe engineers.',
                'scholarship', 'https://research.adobe.com/scholarship/', '2027-03-01', 7.0),
    Opportunity('opp-gfg-hiring-2027', 'GeeksforGeeks Hiring Challenge',
                'Monthly coding hiring challenge — top rankers get referred to partner product companies.',
                'internship', 'https://www.geeksforgeeks.org/', '2027-01-18', 0.0, 'CSE,IT', '3,4'),
    Opportunity('opp-hackwithinfy-2027', 'Infosys HackWithInfy 2027',
                'National coding contest for pre-final year students — winners get PPOs and Power Programmer roles at Infosys.',
                'hackathon', 'https://www.infosys.com/careers/hackwithinfy.html', '2027-03-31', 6.0, 'CSE,IT,ECE,EEE', '3,4'),
    Opportunity('opp-tcs-codevita-2027', 'TCS CodeVita Season 11',
                "World's largest coding contest — solve algorithmic problems over multiple rounds for a TCS Digital offer.",
                'hackathon', 'https://www.tcscodevita.com', '2027-02-05'),
    Opportunity('opp-ethindia-2027', 'ETHIndia 2027 Hackathon',
                "Asia's largest Ethereum hackathon — 36 hours of building on-chain apps with bounties from top protocols.",
                'hackathon', 'https://ethindia.co', '2027-04-15', 0.0, 'CSE,IT,ECE', '2,3,4'),
    Opportunity('opp-gssoc-2027', 'GirlScript Summer of Code 2027',
                'Open-source program where contributors earn certificates, swag and mentorship by shipping real PRs.',
                'open-source', 'https://gssoc.girlscript.tech', '2027-03-20'),
    Opportunity('opp-datathon-2027', 'IIT Madras Datathon 2027',
                'Data science competition on real campus and industry datasets — teams present to faculty and recruiters.',
                'competition', 'https://www.iitm.ac.in', '2027-02-25', 0.0, 'CSE,IT,ECE', '2,3,4'),
    Opportunity('opp-icpc-2027', 'ICPC Asia Regionals 2027',
                "The world's most prestigious competitive programming contest — 3-person teams, 5-hour regional rounds.",
                'competition', 'https://icpc.global', '2027-09-15', 0.0, 'CSE,IT'),
    Opportunity('opp-google-cloud-studyjam-2027', 'Google Cloud Study Jam 2027',
                'Hands-on cloud labs with free credits and a completion badge — perfect first cloud credential.',
                'fellowship', 'https://cloud.google.com/edu', '2027-01-31'),
    Opportunity('opp-aws-educate-2027', 'AWS Educate Cloud Challenge',
                'Self-paced cloud learning with badges and a verified AWS Educate certificate on completion.',
                'fellowship', 'https://aws.amazon.com/education/awseducate/', '2027-02-28'),
    Opportunity('opp-swiggy-hack-2027', 'Swiggy Tech Hackathon 2027',
                'Product-engineering hackathon on logistics and food-tech — winning teams fast-track to internships.',
                'hackathon', 'https://careers.swiggy.com', '2027-03-10', 0.0, 'CSE,IT,ECE', '2,3,4'),
    Opportunity('opp-walmart-codehers-2027', 'Walmart CodeHers 2027',
                'Hiring challenge for women engineering students — coding round, tech interview and a summer internship offer.',
                'internship', 'https://careers.walmart.com', '2027-01-28', 0.0, 'CSE,IT,ECE', '2,3'),
    Opportunity('opp-nasa-spaceapps-2027', 'NASA Space Apps Challenge 2027',
                'Global 48-hour hackathon using NASA open data — open to every branch and skill level.',
                'hackathon', 'https://www.spaceappschallenge.org', '2027-10-02'),
]


_MASK = (1 << 64) - 1


def _rotate(value: int, bits: int) -> int:
    return ((value << bits) & _MASK) | (value >> (64 - bits))


def _round(a: int, b: int, c: int, d: int) -> tuple[int, int, int, int]:
    a, c = (a + b) & _MASK, (c + d) & _MASK
    b, d = _rotate(b, 13) ^ a, _rotate(d, 16) ^ c
    a, c = (_rotate(a, 32) + d) & _MASK, (c + b) & _MASK
    return a, _rotate(b, 17) ^ c, _rotate(c, 32), _rotate(d, 21) ^ a


def student_fingerprint(*fields: str | int) -> str:
    """Match Rust DefaultHasher (SipHash-1-3) for live IDs and sprint logs, not authentication."""
    data = b''.join(value.encode('utf-8') + b'\xff' if isinstance(value, str)
                    else value.to_bytes(8, 'little', signed=True) for value in fields)
    # The last block has 0-7 trailing bytes, padding, then the low byte of the length.
    data += bytes(7 - len(data) % 8) + bytes([len(data) & 255])
    a, b, c, d = 0x736f6d6570736575, 0x646f72616e646f6d, 0x6c7967656e657261, 0x7465646279746573
    for index in range(0, len(data), 8):
        word = int.from_bytes(data[index:index + 8], 'little')
        a, b, c, d = _round(a, b, c, d ^ word)
        a ^= word
    c ^= 0xff
    for _ in range(3):
        a, b, c, d = _round(a, b, c, d)
    return f'{a ^ b ^ c ^ d:016x}'

import { CompanySettings, DropdownMasterConfig } from '../types/erp';
import { saveSettingsDocument } from './firestoreStore';

export interface StateDistrictGroup {
  code: string;
  name: string;
  label: string;
  districts: string[];
}

export const ALL_INDIA_NON_LIQUID_GOODS: string[] = [
  'MS Steel Pipes & Tubes',
  'TMT Bars & Iron Rods',
  'Structural Steel & Plates',
  'HR / CR Steel Coils & Sheets',
  'Iron Ingots / Billets / Pig Iron',
  'Cement Bags (OPC/PPC)',
  'Fly Ash & Bricks',
  'Coal & Coke',
  'Hardware & Machinery Parts',
  'Electrical Transformers & Cables',
  'FMCG & Packaged Food',
  'Rice, Wheat & Food Grains',
  'Sugar, Flour & Spices (Bags)',
  'Tea Chests & Jute Bales',
  'Fertilizer & Agro Seeds',
  'Paper Rolls & Packaging Material',
  'Garments & Textiles',
  'Plastic Granules & PVC Pipes',
  'Auto Spare Parts & Tyres',
  'Electronics & Home Appliances',
  'Solar Panels, Batteries & Inverters',
  'Pharmaceuticals & Medical Boxes',
  'Plyboard, Timber & Furniture',
  'Aluminium Ingots & Extrusions',
  'Ceramic Tiles, Marbles & Sanitaryware',
  'Solid Industrial Chemicals (Bags/Drums)',
  'General Cargo / Sundry Goods',
  // Expanded A-to-Z Solid Transportable Cargo (Zero Liquids)
  'AAC Blocks & Concrete Pavers',
  'Agricultural Implements & Tractor Parts',
  'Aluminium Foils, Coils & Scrap',
  'Animal Feed & Poultry Mash (Bags)',
  'Asbestos & Fibre Cement Sheets',
  'Bakery, Biscuits & Dry Confectionery Cartons',
  'Bamboo, Cane & Coir Products',
  'Bearings, Fasteners, Nuts & Bolts',
  'Bicycles, E-Rickshaw Kits & Cycle Parts',
  'Books, Stationery & Printed Cartons',
  'Brass, Copper & Zinc Ingots/Rods',
  'Building Scaffolding & Shuttering Plates',
  'Carbon Black & Graphite Powder (Bags)',
  'Cast Iron Foundry Castings & Manhole Covers',
  'Caustic Soda Flakes & Soda Ash (Solid Bags)',
  'Chalk, Gypsum & POP Bags',
  'Cold-Rolled Angles, Channels & Beams',
  'Computer Hardware, Servers & Telecom Racks',
  'Cotton Yarn Cones & Raw Cotton Bales',
  'Dal, Pulses & Dry Oilseeds (Bags)',
  'Dolomite, Limestone & Silica Sand (Bags)',
  'Dry Fruits, Cashew & Grocery Cartons',
  'Earthmoving & JCB Spare Assemblies',
  'Electric Motors, Generators & Switchgears',
  'Empty Glass Bottles & Metal Tin Containers',
  'Engineering Fabricated Trusses & Towers',
  'Ferro Alloys, Manganese & Silicon Lumps',
  'Fibre Glass Wool & Insulation Rolls',
  'Footwear, Leather Goods & Rexine Rolls',
  'Galvanized Wire Mesh, Fencing & Nails',
  'Glass Sheets & Toughened Architectural Glass',
  'Grain Husk, Rice Bran & Oilcake (Dry Bags)',
  'Granite Slabs, Kota Stone & Quartz',
  'HDPE / LDPE Woven Sacks & Tarpaulin Bales',
  'Heavy Industrial Valves, Pumps & Boilers',
  'Home Appliances (AC, Fridge, Washing Machine)',
  'Industrial Salt & Mineral Powder (Bags)',
  'Jute Sacks, Hessian Cloth & Twine Bales',
  'Kitchen Utensils, Stainless Steel & Crockery',
  'Laminates, Veneer, MDF & Particle Boards',
  'LED Lights, Fans & Wiring Accessories',
  'Maize, Corn, Sorghum & Millet Bags',
  'Medical Diagnostic Equipment & Dry Consumables',
  'Metal Scrap, Foundry Scrap & Briquettes',
  'Moulded Plastic Crates, Tanks & Furniture',
  'Non-Woven Fabric Rolls & Hygiene Cartons',
  'Office Modular Furniture & Safes',
  'Packing Wood, Pallets & Dunnage Boxes',
  'Paddy, Cottonseed & Dry Agro Produce',
  'Paint Powder Coating & Dry Pigments (Bags)',
  'Paper Cartons, Kraft Paper & Duplex Board',
  'Plywood Doors, Flush Doors & Teak Timber',
  'Polymer Resins, Masterbatch & PP Granules',
  'Refractory Bricks & Fireclay Mortar Bags',
  'Rubber Sheets, Conveyor Belts & Hoses',
  'Sand, Stone Chips & Aggregates (Solid Bulk)',
  'Sanitary Fittings, CPVC Pipes & Water Meters',
  'Soap Bars, Detergent Powder & Toiletries (Cartons)',
  'Spices (Turmeric, Chilli, Coriander Dry Bags)',
  'Stainless Steel Pipes, Plates & Wire Rods',
  'Stationery Paper Reams & Newsprint Reels',
  'Steel Almirahs, Racks & Shelving Systems',
  'Stone Crushers & Quarry Machinery Parts',
  'Surgical Instruments & Hospital Beds',
  'Synthetic Fibres, Polyester Yarn & Fabrics',
  'Tea Cartons, Coffee Beans & Dry Cocoa',
  'Textile Machinery & Loom Spares',
  'Tobacco Leaves (Cured Dry Bales)',
  'Tools, Hand Tools & Workshop Equipment',
  'Two-Wheelers & Packaged Automobile Assemblies',
  'Tyre Retreading Tread Rubber & Tubes',
  'UPVC Windows, Profiles & Aluminium Sections',
  'Vermiculite, Perlite & Bentonite Bags',
  'Welding Electrodes, Rods & Flux Bags',
  'Wire Ropes, Slings & Chain Pulleys',
  'Wooden Logs, Veneer Cores & Charcoal Bags',
  'Zinc Oxide, Titanium Dioxide & Dry Minerals',
];

export const ALL_INDIA_STATES_DISTRICTS: StateDistrictGroup[] = [
  {
    code: '19',
    name: 'West Bengal',
    label: '19 - West Bengal',
    districts: [
      'Kolkata',
      'Howrah',
      'Hooghly',
      'North 24 Parganas',
      'South 24 Parganas',
      'Purba Bardhaman',
      'Paschim Bardhaman',
      'Durgapur',
      'Asansol',
      'Siliguri',
      'Darjeeling',
      'Jalpaiguri',
      'Alipurduar',
      'Cooch Behar',
      'Malda',
      'Uttar Dinajpur (Raiganj)',
      'Dakshin Dinajpur',
      'Murshidabad',
      'Nadia',
      'Birbhum',
      'Bankura',
      'Purulia',
      'Purba Medinipur (Haldia)',
      'Paschim Medinipur',
      'Jhargram',
      'Kalimpong',
    ],
  },
  {
    code: '18',
    name: 'Assam',
    label: '18 - Assam',
    districts: [
      'Guwahati (Kamrup Metro)',
      'Kamrup',
      'Dibrugarh',
      'Tinsukia',
      'Jorhat',
      'Silchar (Cachar)',
      'Nagaon',
      'Tezpur (Sonitpur)',
      'Bongaigaon',
      'Barpeta',
      'Goalpara',
      'Dhubri',
      'Kokrajhar',
      'Sivasagar',
      'Lakhimpur',
      'Karimganj',
    ],
  },
  {
    code: '10',
    name: 'Bihar',
    label: '10 - Bihar',
    districts: [
      'Patna',
      'Gaya',
      'Muzaffarpur',
      'Bhagalpur',
      'Purnia',
      'Darbhanga',
      'Begusarai',
      'Katihar',
      'Araria',
      'Kishanganj',
      'Chapra (Saran)',
      'Hajipur (Vaishali)',
      'Motihari',
      'Bettiah',
      'Samastipur',
      'Munger',
      'Sasaram (Rohtas)',
    ],
  },
  {
    code: '20',
    name: 'Jharkhand',
    label: '20 - Jharkhand',
    districts: [
      'Ranchi',
      'Jamshedpur (East Singhbhum)',
      'Dhanbad',
      'Bokaro',
      'Hazaribagh',
      'Deoghar',
      'Giridih',
      'Ramgarh',
      'Chaibasa (West Singhbhum)',
      'Dumka',
      'Palamu (Daltonganj)',
      'Adityapur (Seraikela)',
    ],
  },
  {
    code: '21',
    name: 'Odisha',
    label: '21 - Odisha',
    districts: [
      'Bhubaneswar (Khordha)',
      'Cuttack',
      'Rourkela (Sundargarh)',
      'Sambalpur',
      'Berhampur (Ganjam)',
      'Balasore',
      'Bhadrak',
      'Jajpur (Kalinganagar)',
      'Angul',
      'Jharsuguda',
      'Paradip (Jagatsinghpur)',
      'Keonjhar',
      'Baripada (Mayurbhanj)',
    ],
  },
  {
    code: '33',
    name: 'Tamil Nadu',
    label: '33 - Tamil Nadu',
    districts: [
      'Chennai',
      'Coimbatore',
      'Madurai',
      'Tiruchirappalli',
      'Salem',
      'Tiruppur',
      'Erode',
      'Vellore',
      'Thoothukudi (Tuticorin)',
      'Hosur (Krishnagiri)',
      'Tirunelveli',
      'Thanjavur',
      'Kanchipuram',
    ],
  },
  {
    code: '09',
    name: 'Uttar Pradesh',
    label: '09 - Uttar Pradesh',
    districts: [
      'Lucknow',
      'Kanpur',
      'Varanasi',
      'Prayagraj',
      'Ghaziabad',
      'Noida (Gautam Buddha Nagar)',
      'Agra',
      'Meerut',
      'Gorakhpur',
      'Bareilly',
      'Aligarh',
      'Moradabad',
    ],
  },
  {
    code: '27',
    name: 'Maharashtra',
    label: '27 - Maharashtra',
    districts: [
      'Mumbai',
      'Pune',
      'Nagpur',
      'Thane',
      'Nashik',
      'Aurangabad',
      'Solapur',
      'Kolhapur',
      'Bhiwandi',
      'Raigad (Panvel)',
    ],
  },
  {
    code: '24',
    name: 'Gujarat',
    label: '24 - Gujarat',
    districts: [
      'Ahmedabad',
      'Surat',
      'Vadodara',
      'Rajkot',
      'Gandhidham (Kutch)',
      'Vapi (Valsad)',
      'Jamnagar',
      'Bhavnagar',
      'Ankleshwar (Bharuch)',
    ],
  },
  {
    code: '22',
    name: 'Chhattisgarh',
    label: '22 - Chhattisgarh',
    districts: ['Raipur', 'Bhilai (Durg)', 'Bilaspur', 'Korba', 'Raigarh', 'Rajnandgaon', 'Jagdalpur'],
  },
  {
    code: '07',
    name: 'Delhi NCR',
    label: '07 - Delhi NCR',
    districts: ['New Delhi', 'North Delhi', 'South Delhi', 'East Delhi', 'West Delhi', 'Gurugram', 'Faridabad'],
  },
  {
    code: '06',
    name: 'Haryana',
    label: '06 - Haryana',
    districts: ['Ambala', 'Panipat', 'Karnal', 'Hisar', 'Rohtak', 'Sonipat', 'Yamunanagar', 'Gurugram', 'Faridabad'],
  },
  {
    code: '03',
    name: 'Punjab',
    label: '03 - Punjab',
    districts: ['Ludhiana', 'Amritsar', 'Jalandhar', 'Patiala', 'Bathinda', 'Mohali', 'Mandi Gobindgarh'],
  },
  {
    code: '08',
    name: 'Rajasthan',
    label: '08 - Rajasthan',
    districts: ['Jaipur', 'Jodhpur', 'Udaipur', 'Kota', 'Bhiwadi (Alwar)', 'Ajmer', 'Bikaner'],
  },
  {
    code: '23',
    name: 'Madhya Pradesh',
    label: '23 - Madhya Pradesh',
    districts: ['Indore', 'Bhopal', 'Jabalpur', 'Gwalior', 'Ujjain', 'Satna', 'Singrauli'],
  },
  {
    code: '37',
    name: 'Andhra Pradesh',
    label: '37 - Andhra Pradesh',
    districts: ['Visakhapatnam', 'Vijayawada', 'Guntur', 'Nellore', 'Tirupati', 'Kakinada'],
  },
  {
    code: '36',
    name: 'Telangana',
    label: '36 - Telangana',
    districts: ['Hyderabad', 'Secunderabad', 'Warangal', 'Nizamabad', 'Karimnagar'],
  },
  {
    code: '29',
    name: 'Karnataka',
    label: '29 - Karnataka',
    districts: ['Bengaluru', 'Hubballi-Dharwad', 'Mangaluru', 'Belagavi', 'Mysuru', 'Ballari'],
  },
  {
    code: '32',
    name: 'Kerala',
    label: '32 - Kerala',
    districts: ['Kochi (Ernakulam)', 'Thiruvananthapuram', 'Kozhikode', 'Thrissur', 'Kollam'],
  },
  {
    code: '16',
    name: 'Tripura',
    label: '16 - Tripura',
    districts: ['Agartala', 'Udaipur', 'Dharmanagar'],
  },
  {
    code: '17',
    name: 'Meghalaya',
    label: '17 - Meghalaya',
    districts: ['Shillong', 'Byrnihat', 'Tura'],
  },
  {
    code: '14',
    name: 'Manipur',
    label: '14 - Manipur',
    districts: ['Imphal'],
  },
  {
    code: '13',
    name: 'Nagaland',
    label: '13 - Nagaland',
    districts: ['Dimapur', 'Kohima'],
  },
  {
    code: '12',
    name: 'Arunachal Pradesh',
    label: '12 - Arunachal Pradesh',
    districts: ['Itanagar', 'Naharlagun'],
  },
  {
    code: '15',
    name: 'Mizoram',
    label: '15 - Mizoram',
    districts: ['Aizawl'],
  },
  {
    code: '11',
    name: 'Sikkim',
    label: '11 - Sikkim',
    districts: ['Gangtok', 'Rangpo'],
  },
  {
    code: '05',
    name: 'Uttarakhand',
    label: '05 - Uttarakhand',
    districts: ['Dehradun', 'Haridwar', 'Rudrapur'],
  },
  {
    code: '02',
    name: 'Himachal Pradesh',
    label: '02 - Himachal Pradesh',
    districts: ['Baddi', 'Shimla', 'Solan'],
  },
  {
    code: '01',
    name: 'Jammu & Kashmir',
    label: '01 - Jammu & Kashmir',
    districts: ['Jammu', 'Srinagar'],
  },
  {
    code: '30',
    name: 'Goa',
    label: '30 - Goa',
    districts: ['Panaji (North Goa)', 'Vasco / Margao (South Goa)'],
  },
  {
    code: '04',
    name: 'Chandigarh',
    label: '04 - Chandigarh',
    districts: ['Chandigarh Industrial Area'],
  },
  {
    code: '26',
    name: 'Dadra & Nagar Haveli and Daman & Diu',
    label: '26 - Dadra & Nagar Haveli and Daman & Diu',
    districts: ['Silvassa', 'Daman', 'Diu'],
  },
  {
    code: '34',
    name: 'Puducherry',
    label: '34 - Puducherry',
    districts: ['Puducherry', 'Karaikal'],
  },
  {
    code: '35',
    name: 'Andaman & Nicobar Islands',
    label: '35 - Andaman & Nicobar Islands',
    districts: ['Port Blair'],
  },
  {
    code: '38',
    name: 'Ladakh',
    label: '38 - Ladakh',
    districts: ['Leh', 'Kargil'],
  },
  {
    code: '31',
    name: 'Lakshadweep',
    label: '31 - Lakshadweep',
    districts: ['Kavaratti'],
  },
  {
    code: '99',
    name: 'International (Nepal / Bangladesh / Bhutan)',
    label: '99 - International (Nepal / Bangladesh / Bhutan)',
    districts: [
      'Birgunj (Nepal)',
      'Biratnagar (Nepal)',
      'Kathmandu (Nepal)',
      'Kakarvitta (Nepal)',
      'Bhairahawa (Nepal)',
      'Benapole (Bangladesh)',
      'Petrapole Border',
      'Chittagong (Bangladesh)',
      'Dhaka (Bangladesh)',
      'Phuentsholing (Bhutan)',
      'Thimphu (Bhutan)',
      'Jaigaon Border',
    ],
  },
];

export const DEFAULT_PACKAGE_MODES: string[] = [
  'BAGS',
  'BALES',
  'BOXES',
  'BUNDLES',
  'CANS / TINS (SEALED)',
  'CARTONS',
  'COILS',
  'CORRUGATED BOXES',
  'CRATES (WOODEN)',
  'DRUMS (SOLID)',
  'FIBER DRUMS',
  'FTL (FULL TRUCK LOAD)',
  'GUNNY BAGS',
  'HDPE BAGS',
  'INCH',
  'JUTE BALES',
  'LOOSE',
  'METER',
  'MTR',
  'MULTI',
  'NOS',
  'NUMBER',
  'NUMBERS',
  'PACKAGES',
  'PALLETS',
  'PART LOAD',
  'PCS',
  'PIECES',
  'PKG',
  'PP SACKS',
  'REELS',
  'ROLLS',
  'SACHETS / POUCHES',
  'SHEETS / PLATES',
  'SHRINK WRAPPED',
  'SKIDS',
  'STEEL DRUMS (SOLID)',
  'TINS / CASES',
  'TRAYS',
  'WOODEN CRATES',
  'WOODEN PALLETS',
];

export const DEFAULT_RATE_MODES: string[] = [
  'CBM',
  'CFT',
  'Container',
  'FIXED',
  'Fixed Lorry Freight (Lump Sum)',
  'KG',
  'KM',
  'MT',
  'PKGS',
  'Per Bag / Sack',
  'Per Box / Carton',
  'Per Inch',
  'Per Kg',
  'Per Km',
  'Per Meter',
  'Per Nos / Piece',
  'Per Package / Box',
  'Per Quintal',
  'Per Ton / MT',
  'Per Trip',
  'Quintal',
  'Trip',
  'WEIGHT',
];

export const DEFAULT_DRIVER_EXPENSES: string[] = [
  'Border / Checkpost Entry',
  'Diesel / Fuel Advance',
  'Driver Advance (Cash / UPI)',
  'Driver Bhatta / Fooding',
  'Extra Waiting / Halting Cash',
  'GPS / Weighing Slip (Kanta)',
  'Loading / Hamali Cash',
  'Miscellaneous Trip Cash',
  'Parking / Yard Entry Fee',
  'Police / Naka / Route Escort',
  'RTO / Permit / Challan',
  'Toll / FASTag Recharge',
  'Tyre Puncture / Mechanical Repair',
  'Unloading / Union Tips',
  'Urea / AdBlue Refill',
];

export const DEFAULT_INVOICE_EXPENSES: string[] = [
  'Collection Charges (Coll.)',
  'Detention Charges',
  'Documentation / Bill Misc Fee',
  'Extra Freight / Route Diversion',
  'Fumigation / Phytosanitary Charges',
  'Godown / Warehousing Charges',
  'Green Tax / Border Entry Charges',
  'Halting / Waiting Charges',
  'Insurance / Carrier Risk Charges',
  'Labour / Hamali Charges',
  'Loading Charges',
  'ODC / Pilot Escort Charges',
  'Palletization / Shrink Wrap Charges',
  'ST / Bilty Charges',
  'Surcharge / Fuel Surcharge',
  'Toll / Checkpost Reimbursement',
  'Unloading Charges',
  'Weighbridge / Kanta Charges',
];

export const DEFAULT_CREDIT_DAY_PRESETS: number[] = [10, 15, 20, 30, 45, 60];

export const DEFAULT_DELIVERY_PLACES: string[] = [
  'Kolkata (Dankuni / Dhulagarh)',
  'Siliguri (Fulbari / Sevoke Road)',
  'Cooch Behar',
  'Alipurduar',
  'Malda',
  'Raiganj',
  'Durgapur',
  'Asansol',
  'Haldia',
  'Guwahati (Assam)',
  'Tinsukia (Assam)',
  'Dibrugarh (Assam)',
  'Silchar (Assam)',
  'Patna (Bihar)',
  'Purnia (Bihar)',
  'Muzaffarpur (Bihar)',
  'Ranchi (Jharkhand)',
  'Jamshedpur (Jharkhand)',
  'Dhanbad (Jharkhand)',
  'Bhubaneswar (Odisha)',
  'Cuttack (Odisha)',
  'Rourkela (Odisha)',
  'Kalinganagar (Odisha)',
  'Raipur (Chhattisgarh)',
  'Delhi NCR',
  'Mumbai / Bhiwandi (Maharashtra)',
  'Ahmedabad (Gujarat)',
  'Chennai (Tamil Nadu)',
  'Coimbatore (Tamil Nadu)',
  'Bengaluru (Karnataka)',
  'Hyderabad (Telangana)',
  'Birgunj (Nepal)',
  'Biratnagar (Nepal)',
  'Kathmandu (Nepal)',
  'Benapole (Bangladesh)',
  'Dhaka (Bangladesh)',
  'Phuentsholing (Bhutan)',
];

export const DEFAULT_DELIVERY_LOCATIONS: string[] = DEFAULT_DELIVERY_PLACES;

export const DEFAULT_DELIVERY_TYPES: string[] = [
  'Door Delivery',
  'Godown Delivery',
  'Factory / Plant Gate Delivery',
  'Port / ICD Delivery',
  'Border / Export Crossing Delivery',
];

export function sortAlphaList(items: string[]): string[] {
  return [...items].sort((a, b) =>
    String(a).localeCompare(String(b), undefined, { sensitivity: 'base', numeric: true })
  );
}

export const COMMON_EXPENSE_HEAD_OPTIONS: string[] = sortAlphaList([
  'Bank Charges & Commission',
  'Broker Commission / Dalali',
  'Detention & Waiting Charges',
  'Diesel & Fuel Expense',
  'Driver Bata & Fooding',
  'GPS & Fastag Recharge',
  'Loading & Labour Charges (Hamali)',
  'Lorry Hire Advance / Balance',
  'Office Rent & Electricity',
  'Permit, Border & Checkpost Fee',
  'RTO, Fitness & Road Tax',
  'Salary & Staff Commission',
  'Telephone & Internet',
  'Toll & Highway Plaza',
  'Tyre, Spare Parts & Repair',
  'Unloading Charges',
  'Vehicle Insurance Premium',
]);

export const COMMON_REMARK_PRESETS: string[] = sortAlphaList([
  '100% Delivery Verified — No Shortage / No Damage',
  'Advance Paid Against Lorry Hire Challan',
  'Balance Locked Pending Signed POD Receipt',
  'Border / Export Crossing Clearance Included',
  'CGST + SGST Applied (Intra-State West Bengal)',
  'Consignee To Pay Basis (RCM Applicable)',
  'Credit Period 15 Days From Bill Submission',
  'Credit Period 30 Days From Bill Submission',
  'Detention Free 2 Days — Extra Per Day Thereafter',
  'Door Delivery Completed With Consignee Stamp',
  'Full & Final Settlement Received via NEFT/RTGS',
  'GST Exempt Export Movement (Nepal / Bangladesh / Bhutan)',
  'Handle With Care — Non-Liquid Dry Cargo',
  'IGST Applied (Interstate Movement Outside WB)',
  'Part Payment Received — Balance Due',
  'TDS Sec 194C Declaration Attached (0% Deduction)',
]);

export const PAYMENT_MODE_OPTIONS: string[] = sortAlphaList([
  'Adjustment',
  'Advance',
  'Bank Transfer',
  'Cash',
  'Cheque',
  'Diesel Slip',
  'IMPS',
  'NEFT',
  'RTGS',
  'UPI',
]);

export const DEFAULT_BANK_NAMES: string[] = sortAlphaList([
  'Axis Bank',
  'Bandhan Bank',
  'Bank of Baroda',
  'Bank of India',
  'Canara Bank',
  'Central Bank of India',
  'Federal Bank',
  'HDFC Bank',
  'ICICI Bank',
  'IDBI Bank',
  'Indian Bank',
  'IndusInd Bank',
  'Kotak Mahindra Bank',
  'Punjab & Sind Bank',
  'Punjab National Bank',
  'State Bank of India',
  'UCO Bank',
  'Union Bank of India',
  'Yes Bank',
]);

export const VEHICLE_MAKE_OPTIONS: string[] = sortAlphaList([
  'AMW (Asia Motor Works)',
  'Ashok Leyland',
  'Bajaj',
  'BharatBenz',
  'Eicher',
  'Force Motors',
  'Hino',
  'Isuzu',
  'Mahindra',
  'MAN',
  'Maruti Suzuki',
  'Piaggio',
  'Scania',
  'SML Isuzu',
  'Tata Motors',
  'Volvo',
]);

export const VEHICLE_BODY_TYPE_OPTIONS: string[] = [
  'Full Dala Body',
  'Half Dala Body',
  'Open Body',
  'Closed Container 20ft',
  'Closed Container 32ft',
  'Closed Container 40ft',
  'Flatbed Trailer',
  'Low-Bed Trailer',
  'Semi Low-Bed Trailer',
  'Skeleton Trailer',
  'Bulker / Tanker',
  'Tipper / Hyva',
  'Reefer Van',
  'LCV / Pickup',
  '6W',
  '10W',
  '12W',
  '14W',
  '16W',
  '18W',
  '22W',
];

export const VEHICLE_COLOR_OPTIONS: string[] = sortAlphaList([
  'Black',
  'Blue',
  'Brown',
  'Cream',
  'Golden',
  'Green',
  'Grey',
  'Maroon',
  'Multi-Color',
  'Orange / Saffron',
  'Red',
  'Silver',
  'White',
  'Yellow',
]);

export const ALL_INDIA_BRANCH_OPTIONS: string[] = sortAlphaList([
  'Asansol',
  'Dankuni',
  'Delhi NCR',
  'Durgapur',
  'Guwahati',
  'Haldia',
  'Howrah',
  'Jharkhand',
  'Kharagpur',
  'Kolkata',
  'Mumbai',
  'Patna',
  'Ranchi',
  'Siliguri',
  'Varanasi',
]);

export const DELIVERY_MODE_CODES = [
  { code: 'P', label: 'P = Party Delivery (Door)' },
  { code: 'G', label: 'G = Godown Delivery' },
  { code: 'D', label: 'D = Dock / Hub Delivery' },
] as const;

export const GST_PAID_BY_CODES = [
  { code: 'R', mapped: 'Consignor', label: 'R = Consignor (RCM)' },
  { code: 'E', mapped: 'Consignee', label: 'E = Consignee (RCM)' },
  { code: 'T', mapped: 'Transporter', label: 'T = Transporter (FCM)' },
] as const;

export const RISK_TYPE_CODES = [
  { code: 'O', label: "O = Owner's Risk" },
  { code: 'C', label: "C = Carrier's Risk" },
  { code: 'I', label: 'I = Insurance Risk' },
] as const;

export const BILL_REMARK_PRESETS: string[] = sortAlphaList([
  '100% Delivery Verified With Signed POD Attached',
  'Advance Received Deducted — Balance Payable',
  'Consignee To Pay Basis (GST Under RCM)',
  'Consignor To Pay Basis (GST Under RCM)',
  'Detention Beyond 48 Hrs Extra As Per Agreement',
  'Direct Door Delivery Completed On Time',
  'Export Freight Zero-Rated GST (Bangladesh / Nepal / Bhutan)',
  'Full Truck Load Freight Charges',
  'Loading & Unloading Extra At Actuals',
  'Part-Load / Parcel Consolidation Freight',
]);

export const BILL_FOOTNOTE_PRESETS: string[] = [
  'Terms: Subject to Kolkata Jurisdiction. Payment due within 15/30 days; 18% p.a. interest on delayed payment.',
  'RCM Note: GST on GTA Service is payable directly by the Recipient under Reverse Charge Notification 13/2017-CT(R).',
  'Export Exemption: International Freight up to Nepal / Bangladesh / Bhutan Border Exempt under SAC 9965/9967.',
  'TDS Exemption: Sec 194C Non-Deduction Declaration & PAN Copy (DGTPS3540M) attached with this Bill.',
];

export function mergeDropdownOptions(existing: string[], additions: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const raw of [...(existing || []), ...(additions || [])]) {
    const clean = String(raw || '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(clean);
    }
  }

  return sortAlphaList(result);
}

export const DEFAULT_COST_CENTERS: string[] = sortAlphaList([
  'Admin & Head Office',
  'Dankuni Hub',
  'Durgapur Industrial Corridor',
  'Haldia Port Operations',
  'Howrah Fleet Yard',
  'Kolkata HQ Fleet',
  'Petrapole / Bangladesh Border',
  'Raxaul / Nepal Border',
  'Siliguri North Bengal Hub',
]);

export const DEFAULT_PLANT_CODES: string[] = sortAlphaList([
  'PLT-01 KOLKATA HQ',
  'PLT-02 HOWRAH',
  'PLT-03 DANKUNI',
  'PLT-04 HALDIA',
  'PLT-05 DURGAPUR',
  'PLT-06 SILIGURI',
  'PLT-07 ASANSOL',
  'PLT-08 RAXAUL',
]);

export const DEFAULT_ACCOUNT_GROUPS: string[] = sortAlphaList([
  'Bank Accounts',
  'Cash-in-Hand',
  'Direct Expenses (Lorry Hire / Fuel / Toll)',
  'Direct Income (Freight & Hire)',
  'Duties & Taxes (GST / TDS)',
  'Fixed Assets (Vehicles / Office)',
  'Indirect Expenses (Office / Admin / Salary)',
  'Sundry Creditors (Lorry Owners / Brokers)',
  'Sundry Debtors (Billing Parties)',
  'Unsecured Loans & Advances',
]);

export const DEFAULT_INVOICE_DESCRIPTIONS: string[] = sortAlphaList([
  'Border / Customs Clearance Charges',
  'Detention / Halting Charges',
  'Freight Charges',
  'Full Truck Load Freight Charges',
  'Fumigation & Packing Charges',
  'Loading & Unloading Charges (Hamali)',
  'Multi-Point Delivery Charges',
  'Part-Load / Parcel Freight Charges',
  'Surcharge & Statistical Charges',
  'Transit Insurance Charges',
]);

export type DropdownCategoryKey =
  | 'goodsTypes'
  | 'packageModes'
  | 'rateModes'
  | 'deliveryPlaces'
  | 'driverExpenses'
  | 'invoiceExpenses'
  | 'invoiceDescriptions'
  | 'costCenters'
  | 'plantCodes'
  | 'accountGroups'
  | 'states'
  | 'bankNames'
  | 'paymentModes'
  | 'vehicleBodyTypes';

const CATEGORY_DEFAULTS: Record<DropdownCategoryKey, string[]> = {
  goodsTypes: ALL_INDIA_NON_LIQUID_GOODS,
  packageModes: DEFAULT_PACKAGE_MODES,
  rateModes: DEFAULT_RATE_MODES,
  deliveryPlaces: DEFAULT_DELIVERY_PLACES,
  driverExpenses: DEFAULT_DRIVER_EXPENSES,
  invoiceExpenses: DEFAULT_INVOICE_EXPENSES,
  invoiceDescriptions: DEFAULT_INVOICE_DESCRIPTIONS,
  costCenters: DEFAULT_COST_CENTERS,
  plantCodes: DEFAULT_PLANT_CODES,
  accountGroups: DEFAULT_ACCOUNT_GROUPS,
  states: ALL_INDIA_STATES_DISTRICTS.map((s) => s.label),
  bankNames: DEFAULT_BANK_NAMES,
  paymentModes: PAYMENT_MODE_OPTIONS,
  vehicleBodyTypes: VEHICLE_BODY_TYPE_OPTIONS,
};

const MERGE_WITH_DEFAULTS_CATEGORIES = new Set<DropdownCategoryKey>([
  'packageModes',
  'goodsTypes',
  'rateModes',
  'deliveryPlaces',
  'driverExpenses',
  'invoiceExpenses',
  'invoiceDescriptions',
  'costCenters',
  'plantCodes',
  'accountGroups',
  'paymentModes',
]);

export function getEffectiveDropdownList(
  company: CompanySettings,
  category: DropdownCategoryKey
): string[] {
  const custom = company.dropdownMaster?.[category];
  const hiddenKeys = new Set(
    (company.dropdownMaster?.deletedDefaults?.[category] || [])
      .map((s) => String(s || '').trim().toLowerCase())
      .filter(Boolean)
  );
  if (Array.isArray(custom)) {
    if (MERGE_WITH_DEFAULTS_CATEGORIES.has(category)) {
      const activeDefaults = CATEGORY_DEFAULTS[category].filter(
        (item) => !hiddenKeys.has(item.trim().toLowerCase())
      );
      return mergeDropdownOptions(activeDefaults, custom);
    }
    return sortAlphaList(custom);
  }
  return sortAlphaList(
    CATEGORY_DEFAULTS[category].filter((item) => !hiddenKeys.has(item.trim().toLowerCase()))
  );
}

export function getEffectiveDistrictsForState(
  company: CompanySettings,
  stateLabel: string
): string[] {
  const trimmed = String(stateLabel || '').trim();
  const matchedRegion =
    ALL_INDIA_STATES_DISTRICTS.find(
      (s) =>
        s.label.toLowerCase() === trimmed.toLowerCase() ||
        s.name.toLowerCase() === trimmed.toLowerCase() ||
        s.code.toLowerCase() === trimmed.toLowerCase()
    ) ||
    (trimmed.length >= 3
      ? ALL_INDIA_STATES_DISTRICTS.find(
          (s) =>
            s.label.toLowerCase().includes(trimmed.toLowerCase()) ||
            trimmed.toLowerCase().includes(s.name.split('(')[0].trim().toLowerCase())
        )
      : undefined);
  const customMap = company.dropdownMaster?.districtsByState || {};
  const customExact =
    (trimmed && Array.isArray(customMap[trimmed]) && customMap[trimmed]) ||
    (matchedRegion?.label && Array.isArray(customMap[matchedRegion.label]) && customMap[matchedRegion.label]);
  if (customExact) {
    return sortAlphaList(customExact);
  }
  return matchedRegion
    ? sortAlphaList([...matchedRegion.districts])
    : sortAlphaList(ALL_INDIA_STATES_DISTRICTS.flatMap((s) => s.districts).slice(0, 60));
}

export function getEffectiveCreditDayPresets(company: CompanySettings): number[] {
  const custom = company.dropdownMaster?.creditDayPresets;
  const combined = Array.from(
    new Set([...DEFAULT_CREDIT_DAY_PRESETS, ...(custom || [])].filter((n) => n > 0))
  ).sort((a, b) => a - b);
  return combined.length > 0 ? combined : DEFAULT_CREDIT_DAY_PRESETS;
}

async function persistDropdownMaster(
  ownerUid: string,
  company: CompanySettings,
  nextMaster: DropdownMasterConfig
): Promise<void> {
  const payload: CompanySettings = {
    ...company,
    ownerUid: company.ownerUid || ownerUid,
    dropdownMaster: nextMaster,
  };
  await saveSettingsDocument(
    'company',
    payload as unknown as Record<string, unknown>,
    Boolean(company.ownerUid)
  );
}

export interface DropdownMutationResult {
  status: 'added' | 'updated' | 'deleted' | 'duplicate' | 'empty';
  existingMatch?: string;
}

export async function addDropdownItem(
  ownerUid: string,
  company: CompanySettings,
  category: DropdownCategoryKey,
  newValue: string
): Promise<DropdownMutationResult> {
  const clean = newValue.trim();
  if (!clean) return { status: 'empty' };
  const current = getEffectiveDropdownList(company, category);
  const dup = current.find((item) => item.trim().toLowerCase() === clean.toLowerCase());
  if (dup) {
    return { status: 'duplicate', existingMatch: dup };
  }
  const updated = mergeDropdownOptions(current, [clean]);
  const prevDeleted = company.dropdownMaster?.deletedDefaults || {};
  const nextDeletedCat = (prevDeleted[category] || []).filter(
    (s) => s.trim().toLowerCase() !== clean.toLowerCase()
  );
  const nextDeleted = { ...prevDeleted };
  if (nextDeletedCat.length > 0) nextDeleted[category] = nextDeletedCat;
  else delete nextDeleted[category];

  await persistDropdownMaster(ownerUid, company, {
    ...(company.dropdownMaster || {}),
    [category]: updated,
    ...(Object.keys(nextDeleted).length > 0 ? { deletedDefaults: nextDeleted } : { deletedDefaults: {} }),
  });
  return { status: 'added' };
}

export async function editDropdownItem(
  ownerUid: string,
  company: CompanySettings,
  category: DropdownCategoryKey,
  oldValue: string,
  newValue: string
): Promise<DropdownMutationResult> {
  const clean = newValue.trim();
  if (!clean) return { status: 'empty' };
  const current = getEffectiveDropdownList(company, category);
  const duplicateOther = current.find(
    (item) =>
      item.trim().toLowerCase() !== oldValue.trim().toLowerCase() &&
      item.trim().toLowerCase() === clean.toLowerCase()
  );
  if (duplicateOther) {
    return { status: 'duplicate', existingMatch: duplicateOther };
  }

  const updated = mergeDropdownOptions(
    current.map((item) => (item === oldValue ? clean : item)),
    []
  );

  const prevDeleted = { ...(company.dropdownMaster?.deletedDefaults || {}) };
  const oldKey = oldValue.trim().toLowerCase();
  const cleanKey = clean.toLowerCase();
  const isBuiltInDefault = CATEGORY_DEFAULTS[category].some(
    (d) => d.trim().toLowerCase() === oldKey
  );
  let nextDeletedCat = (prevDeleted[category] || []).filter(
    (s) => s.trim().toLowerCase() !== cleanKey
  );
  if (isBuiltInDefault && oldKey !== cleanKey && !nextDeletedCat.some((s) => s.toLowerCase() === oldKey)) {
    nextDeletedCat = [...nextDeletedCat, oldValue];
  }
  if (nextDeletedCat.length > 0) prevDeleted[category] = nextDeletedCat;
  else delete prevDeleted[category];

  await persistDropdownMaster(ownerUid, company, {
    ...(company.dropdownMaster || {}),
    [category]: updated,
    ...(Object.keys(prevDeleted).length > 0 ? { deletedDefaults: prevDeleted } : { deletedDefaults: {} }),
  });
  return { status: 'updated' };
}

export async function deleteDropdownItem(
  ownerUid: string,
  company: CompanySettings,
  category: DropdownCategoryKey,
  targetValue: string
): Promise<DropdownMutationResult> {
  const current = getEffectiveDropdownList(company, category);
  const targetKey = targetValue.trim().toLowerCase();
  const updated = current.filter((item) => item.trim().toLowerCase() !== targetKey);

  const prevDeleted = { ...(company.dropdownMaster?.deletedDefaults || {}) };
  const isBuiltInDefault = CATEGORY_DEFAULTS[category].some(
    (d) => d.trim().toLowerCase() === targetKey
  );
  if (isBuiltInDefault) {
    const existingList = prevDeleted[category] || [];
    if (!existingList.some((s) => s.trim().toLowerCase() === targetKey)) {
      prevDeleted[category] = [...existingList, targetValue];
    }
  }

  await persistDropdownMaster(ownerUid, company, {
    ...(company.dropdownMaster || {}),
    [category]: updated,
    ...(Object.keys(prevDeleted).length > 0 ? { deletedDefaults: prevDeleted } : { deletedDefaults: {} }),
  });
  return { status: 'deleted' };
}

export async function upsertDistrictItem(
  ownerUid: string,
  company: CompanySettings,
  stateLabel: string,
  action: { type: 'add'; value: string } | { type: 'edit'; oldValue: string; newValue: string } | { type: 'delete'; value: string }
): Promise<DropdownMutationResult> {
  const key = stateLabel.trim() || 'General';
  const current = getEffectiveDistrictsForState(company, key);
  let nextList = current;
  let resultStatus: DropdownMutationResult['status'] = 'updated';
  if (action.type === 'add') {
    const clean = action.value.trim();
    if (!clean) return { status: 'empty' };
    const dup = current.find((d) => d.trim().toLowerCase() === clean.toLowerCase());
    if (dup) return { status: 'duplicate', existingMatch: dup };
    nextList = mergeDropdownOptions(current, [clean]);
    resultStatus = 'added';
  } else if (action.type === 'edit') {
    const clean = action.newValue.trim();
    if (!clean) return { status: 'empty' };
    const dup = current.find(
      (d) =>
        d.trim().toLowerCase() !== action.oldValue.trim().toLowerCase() &&
        d.trim().toLowerCase() === clean.toLowerCase()
    );
    if (dup) return { status: 'duplicate', existingMatch: dup };
    nextList = mergeDropdownOptions(
      current.map((d) => (d === action.oldValue ? clean : d)),
      []
    );
    resultStatus = 'updated';
  } else if (action.type === 'delete') {
    nextList = current.filter((d) => d !== action.value);
    resultStatus = 'deleted';
  }
  await persistDropdownMaster(ownerUid, company, {
    ...(company.dropdownMaster || {}),
    districtsByState: {
      ...(company.dropdownMaster?.districtsByState || {}),
      [key]: nextList,
    },
  });
  return { status: resultStatus };
}

export async function resetDropdownCategory(
  ownerUid: string,
  company: CompanySettings,
  category: DropdownCategoryKey
): Promise<void> {
  const next = { ...(company.dropdownMaster || {}) };
  delete next[category];
  if (next.deletedDefaults) {
    const nextDeleted = { ...next.deletedDefaults };
    delete nextDeleted[category];
    if (Object.keys(nextDeleted).length > 0) next.deletedDefaults = nextDeleted;
    else delete next.deletedDefaults;
  }
  await persistDropdownMaster(ownerUid, company, next);
}

export async function updateCreditDayPresets(
  ownerUid: string,
  company: CompanySettings,
  presets: number[]
): Promise<void> {
  const clean = Array.from(new Set(presets.map((n) => Math.round(Number(n))).filter((n) => n > 0 && n <= 365))).sort(
    (a, b) => a - b
  );
  await persistDropdownMaster(ownerUid, company, {
    ...(company.dropdownMaster || {}),
    creditDayPresets: clean,
  });
}


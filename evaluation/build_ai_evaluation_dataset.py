"""Build the held-out GreenTrust Phase 2 AI evaluation datasets.

The output is curated/synthetic evaluation data. It is intentionally separate
from processor/data/claim_training_data.json and must not be used to train the
classifier. Keeping the builder in the repo makes the composition auditable;
the generated JSON files are the frozen evaluation inputs.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "evaluation" / "data"
CLAIM_PATH = DATA_DIR / "claim_evaluation.json"
DOCUMENT_PATH = DATA_DIR / "document_evaluation.json"

# Each spec supplies distinct evidence cores. The builder combines them with
# source/routing contexts; group_id records the template family so leakage and
# near-duplicate checks can be interpreted honestly.
SPECS = {
    "renewable_energy": dict(category="energy", label="Renewable energy use",
        clear=["A rooftop photovoltaic array met most daytime electricity demand during the audit period", "The property purchased certified wind electricity for the guestroom blocks"],
        para=["Sunlight captured above the laundry now powers pumps and corridor lights", "Clean power from an off-site wind contract covers the main building"],
        measured=("Metered solar generation supplied {v}% of total electricity in March", 57, "percent"),
        absolute=("The solar plant generated {v} kWh during the billing month", 18450, "kWh"),
        presence="Solar panels are installed above the banquet hall",
        negative="The property has no solar, wind, hydro, biomass or geothermal generation",
        adverse="Although the brochure promotes clean power, every unit consumed came from diesel generators and the grid",
        near="Guests can watch the sunrise from the rooftop terrace",
        vague="Our sunny, nature-loving hotel is truly sustainable",
        secondary=("energy_monitoring", "and a dashboard tracks generation every hour"),
        mixed="but nobody tracks how much power the building consumes",
        borderline="A small solar water heater serves only the staff washroom",
        dated=("Utility statement dated 2026-11-15 confirms renewable electricity was {v}% of supply", 64, "percent")),
    "energy_consumption": dict(category="energy", label="Energy consumption measured",
        clear=["The main meter recorded total electricity demand for every department", "Utility readings show how much power the kitchens and rooms consumed"],
        para=["Monthly meter books reconcile grid imports with occupied-room nights", "Engineering logs the building's kilowatt-hour demand each morning"],
        measured=("Electricity consumption was {v} kWh for the March billing cycle", 48200, "kWh"),
        absolute=("The utility meter advanced by {v} kWh between the two readings", 39120, "kWh"),
        presence="An electricity meter is read at the main distribution board",
        negative="Nobody records electricity use and there are no meter readings",
        adverse="The hotel claims measured demand, but the meter has been broken and unread for a year",
        near="Guest rooms have a television and a kettle",
        vague="We care deeply about energy and always do our best",
        secondary=("energy_monitoring", "and unusual night demand triggers an engineering alert"),
        mixed="but department managers never review the readings",
        borderline="One sub-meter exists, although its readings are rarely recorded",
        dated=("Electricity bill dated 2026-11-30 reports consumption of {v} kWh", 44180, "kWh")),
    "energy_efficiency": dict(category="energy", label="Energy efficiency measures",
        clear=["Variable-speed pumps and insulated hot-water lines reduced electricity demand", "Motion sensors switch corridor lighting off when floors are empty"],
        para=["Efficient chillers and shaded windows keep rooms cool with less power", "The laundry replaced old motors with high-efficiency units"],
        measured=("LED and sensor retrofits reduced lighting demand by {v}%", 34, "percent"),
        absolute=("The retrofit avoided {v} kWh compared with the previous quarter", 9200, "kWh"),
        presence="LED lamps are fitted in the lobby and corridors",
        negative="Old incandescent lamps and inefficient pumps remain in use throughout the hotel",
        adverse="The property advertises efficient lighting, but most fittings are still high-wattage incandescent bulbs",
        near="The lobby lights create a warm evening atmosphere",
        vague="Our bright hotel follows the best green practices",
        secondary=("energy_consumption", "while metered demand is reported monthly"),
        mixed="but total electricity consumption is not measured",
        borderline="A few LED bulbs were installed in the manager's office",
        dated=("Vendor invoice dated 2026-10-18 confirms efficient lighting cut demand by {v}%", 29, "percent")),
    "energy_monitoring": dict(category="energy", label="Energy monitoring / policy",
        clear=["Engineering reviews department electricity dashboards every Monday", "Sub-meter alerts identify abnormal night-time power demand"],
        para=["A weekly energy meeting compares kitchen, laundry and room consumption", "The chief engineer tracks power use against occupancy and weather"],
        measured=("Energy dashboards cover {v}% of the property's electricity load", 88, "percent"),
        absolute=("The monitoring system tracked {v} kWh of metered load this month", 48200, "kWh"),
        presence="An energy dashboard is available to the engineering team",
        negative="There is no energy policy, dashboard or routine review of power demand",
        adverse="The hotel claims active monitoring, but meter data has not been reviewed for eleven months",
        near="The engineering office has a noticeboard with staff rosters",
        vague="We are an environmentally friendly hotel that values energy",
        secondary=("energy_efficiency", "and the findings funded sensor-controlled lighting"),
        mixed="but inefficient equipment was never replaced",
        borderline="A spreadsheet exists, although it is updated only once a year",
        dated=("Audit dated 2026-11-12 found {v}% of electricity load under active monitoring", 91, "percent")),
    "low_carbon_transport": dict(category="energy", label="Low-carbon transport",
        clear=["Two electric shuttles carry guests between the hotel and railway station", "Secure bicycle parking and rental cycles are available at reception"],
        para=["Visitors can charge electric cars overnight in the basement", "Staff use an electric cart for luggage and housekeeping supplies"],
        measured=("Electric shuttles completed {v}% of guest transfers last month", 76, "percent"),
        absolute=("Guests travelled {v} km using the hotel's electric shuttle", 3180, "km"),
        presence="An EV charging point is installed near the entrance",
        negative="All guest transfers use diesel cars and there is no bicycle or EV facility",
        adverse="The website promotes electric transfers, but the only shuttle is an old diesel vehicle",
        near="The hotel is ten minutes from the airport by road",
        vague="Our green hotel loves clean journeys and nature",
        secondary=("guest_engagement", "and guests receive a map of walking routes"),
        mixed="but guests are never told about lower-carbon travel choices",
        borderline="One bicycle is kept for staff errands",
        dated=("Transport invoice dated 2026-11-20 shows electric vehicles handled {v}% of transfers", 69, "percent")),
    "water_consumption": dict(category="water", label="Water consumption measured",
        clear=["The municipal meter records total water demand for the whole property", "Engineering reconciles borewell and tanker volumes every month"],
        para=["Daily flow readings show how much water kitchens and rooms use", "Water demand is reported per occupied room in the utility log"],
        measured=("Total water consumption was {v} litres during March", 412000, "litres"),
        absolute=("The main water meter recorded {v} litres in the billing period", 386000, "litres"),
        presence="A water meter is installed at the municipal inlet",
        negative="Water use is not metered and no consumption records exist",
        adverse="The hotel claims measured water demand, but its only meter stopped working last year",
        near="The swimming pool is cleaned every morning",
        vague="We love water and protect Mother Nature",
        secondary=("water_monitoring", "and night-flow alerts help locate leaks"),
        mixed="but leaks are not monitored or repaired promptly",
        borderline="A meter exists, although readings are taken only when bills arrive",
        dated=("Water utility statement dated 2026-11-30 reports {v} litres consumed", 365000, "litres")),
    "water_recycling": dict(category="water", label="Water recycling / reuse",
        clear=["Treated greywater irrigates gardens and flushes staff toilets", "The sewage treatment plant supplies recycled water to cooling towers"],
        para=["Bathroom wastewater is purified and returned for landscape irrigation", "Laundry rinse water is filtered for reuse in floor washing"],
        measured=("Recycled wastewater met {v}% of non-potable water demand", 52, "percent"),
        absolute=("The treatment plant reused {v} litres of wastewater in March", 148000, "litres"),
        presence="A wastewater treatment plant operates behind the laundry",
        negative="All sewage is discharged untreated and no wastewater is reused",
        adverse="The brochure claims water recycling, but untreated effluent flows directly into the stream",
        near="Garden sprinklers run for twenty minutes each evening",
        vague="Our eco-friendly hotel cares for every drop",
        secondary=("water_consumption", "while total demand is metered monthly"),
        mixed="but total water consumption is never measured",
        borderline="A small bucket of rinse water is occasionally used for plants",
        dated=("Utility audit dated 2026-11-14 verified wastewater reuse at {v}%", 58, "percent")),
    "rainwater_harvesting": dict(category="water", label="Rainwater harvesting",
        clear=["Roof runoff is filtered into underground tanks for flushing", "Monsoon rain recharges pits around the garden boundary"],
        para=["Gutters direct stormwater to storage used during dry weeks", "Rain collected from the convention roof supplies landscape irrigation"],
        measured=("Rainwater harvesting supplied {v}% of irrigation demand", 44, "percent"),
        absolute=("The rainwater tanks stored {v} litres during the monsoon", 92000, "litres"),
        presence="Rainwater pipes connect the roof to a storage tank",
        negative="Rain runs off the roof into drains and is not captured or recharged",
        adverse="The hotel advertises rainwater harvesting, but the collection tank has been disconnected and dry",
        near="The roof terrace offers views of monsoon clouds",
        vague="We celebrate rain and are a truly sustainable hotel",
        secondary=("water_efficiency", "and drip lines distribute the stored water efficiently"),
        mixed="but garden hoses waste most of the stored water",
        borderline="One small barrel collects rain from a shed roof",
        dated=("Water audit dated 2026-10-26 measured rainwater supply at {v}% of garden demand", 47, "percent")),
    "water_efficiency": dict(category="water", label="Water-saving fixtures / linen reuse",
        clear=["Low-flow showers and dual-flush toilets are fitted in guest bathrooms", "Guests may reuse towels and bed linen for a second night"],
        para=["Aerators restrict tap flow without reducing washing comfort", "Subsurface lines release small amounts of water beside each shrub"],
        measured=("Efficient fixtures and linen reuse reduced water demand by {v}%", 31, "percent"),
        absolute=("The fixture programme saved {v} litres compared with last March", 64000, "litres"),
        presence="Low-flow aerators are fitted to bathroom taps",
        negative="High-flow showers are used and towels are replaced after every use",
        adverse="The hotel promotes towel reuse, but housekeeping replaces every towel daily regardless of guest choice",
        near="Bathrooms have large mirrors and marble counters",
        vague="Our green hotel always saves water in the best way",
        secondary=("guest_engagement", "and bathroom cards explain the reuse choice"),
        mixed="but guests receive no information about saving water",
        borderline="Two staff toilets have dual-flush mechanisms",
        dated=("Plumbing invoice dated 2026-11-08 confirms water-saving fixtures cut use by {v}%", 27, "percent")),
    "water_monitoring": dict(category="water", label="Water monitoring",
        clear=["Flow meters and night-flow alerts identify leaks by building zone", "Engineering reviews water demand against occupancy every week"],
        para=["A dashboard flags unusual consumption in the laundry and kitchen", "Leak inspections follow any unexplained rise in meter readings"],
        measured=("Water monitoring covers {v}% of total property demand", 86, "percent"),
        absolute=("Leak repairs saved an estimated {v} litres this quarter", 28000, "litres"),
        presence="Leak-detection checks are included in engineering rounds",
        negative="There are no flow meters, leak checks or water-use reviews",
        adverse="The hotel claims leak monitoring, but a burst pipe ran unnoticed for six weeks",
        near="Plumbers visit when guests report a blocked drain",
        vague="We watch over water because we care for nature",
        secondary=("water_consumption", "and total consumption is reported per guest-night"),
        mixed="but total water consumption is not recorded",
        borderline="One zone meter is checked during annual maintenance",
        dated=("Audit dated 2026-11-19 found {v}% of water demand under active monitoring", 89, "percent")),
    "waste_segregation": dict(category="waste", label="Waste segregation",
        clear=["Wet, dry, glass and hazardous waste are separated at source", "Colour-coded bins in kitchens keep organics apart from packaging"],
        para=["Housekeeping sorts recyclables before material reaches the waste yard", "Guests and staff use labelled streams for food, paper and residual waste"],
        measured=("Waste segregation reached {v}% of total discarded material", 87, "percent"),
        absolute=("Staff separated {v} kg of waste into labelled streams", 6420, "kg"),
        presence="Separate bins are provided for wet and dry waste",
        negative="All waste is mixed in one container without sorting",
        adverse="The hotel claims segregation, but kitchen, plastic and glass waste are dumped together",
        near="Bins near the lift are emptied twice a day",
        vague="Our clean green hotel follows best waste practices",
        secondary=("recycling_composting", "and sorted organics are composted on site"),
        mixed="but sorted material is later mixed and landfilled",
        borderline="One office bin separates paper from general waste",
        dated=("Waste receipt dated 2026-11-22 confirms segregation of {v}% of waste", 90, "percent")),
    "recycling_composting": dict(category="waste", label="Recycling / composting",
        clear=["Food scraps and garden clippings are composted for the vegetable beds", "Glass, metal and cardboard are sent to authorised recyclers"],
        para=["Kitchen organics become compost instead of landfill waste", "Spent fryer oil leaves with a processor that turns it into fuel"],
        measured=("Recycling and composting diverted {v}% of waste from landfill", 78, "percent"),
        absolute=("The hotel composted {v} kg of organic waste in March", 2860, "kg"),
        presence="A composting unit operates beside the service yard",
        negative="No material is recycled or composted; everything goes to landfill",
        adverse="The brochure claims composting, but food waste is mixed with plastic and dumped",
        near="Gardeners prune hedges every Friday",
        vague="We love nature and handle waste responsibly",
        secondary=("waste_segregation", "after staff separate organics at source"),
        mixed="but waste is not separated before collection",
        borderline="Coffee grounds from the cafe are occasionally added to plants",
        dated=("Vendor receipt dated 2026-11-25 verifies recycling and composting at {v}%", 81, "percent")),
    "plastic_reduction": dict(category="waste", label="Single-use plastic reduction",
        clear=["Refillable glass bottles replace disposable water bottles in rooms", "Bulk dispensers supply shampoo and soap without miniature plastic bottles"],
        para=["Visitors are issued reusable metal bottles at check-in", "Paper straws and reusable cutlery replaced disposable plastic items"],
        measured=("Single-use plastic consumption fell by {v}% after refill systems began", 92, "percent"),
        absolute=("The programme avoided {v} kg of disposable plastic this quarter", 418, "kg"),
        presence="Refillable dispensers are installed in guest bathrooms",
        negative="Disposable plastic bottles, straws and cutlery are provided throughout the hotel",
        adverse="The hotel claims plastic-free rooms, but sealed plastic bottles are placed in every room",
        near="The gift shop sells colourful plastic toys",
        vague="Our plastic-conscious hotel is truly eco-friendly",
        secondary=("guest_engagement", "and guests are invited to refill bottles at water stations"),
        mixed="but guests are not told where to refill bottles",
        borderline="Paper straws are available only when guests ask",
        dated=("Procurement audit dated 2026-11-16 measured single-use plastic reduction at {v}%", 89, "percent")),
    "food_waste": dict(category="waste", label="Food-waste reduction",
        clear=["Buffet production is forecast from occupancy to prevent surplus cooking", "Safe surplus meals are donated to a nearby community kitchen"],
        para=["Chefs weigh plate waste and adjust portion sizes each week", "Unsold bread is converted into staff meals instead of being discarded"],
        measured=("Food-waste reduction measures cut discarded food by {v}%", 63, "percent"),
        absolute=("The kitchen donated {v} kg of safe surplus food in March", 740, "kg"),
        presence="A surplus-food donation arrangement operates with a local charity",
        negative="Large quantities of edible buffet food are thrown away every night",
        adverse="The hotel claims food donation, but edible surplus is routinely dumped in mixed waste",
        near="The restaurant offers a large breakfast buffet",
        vague="Our caring kitchen wastes nothing and loves nature",
        secondary=("recycling_composting", "while inedible scraps are composted"),
        mixed="but inedible food scraps are mixed with plastic waste",
        borderline="Staff occasionally take leftover bread home",
        dated=("Kitchen audit dated 2026-11-21 verified food-waste reduction of {v}%", 58, "percent")),
    "safe_waste_disposal": dict(category="waste", label="Safe / authorised waste disposal",
        clear=["A licensed contractor removes chemical and medical waste with transfer receipts", "Hazardous waste is stored in sealed, labelled containers before authorised collection"],
        para=["Expired paints and solvents leave only through a permitted disposal vendor", "Battery and e-waste collections are documented by the authorised recycler"],
        measured=("Authorised contractors handled {v}% of hazardous waste generated", 100, "percent"),
        absolute=("Licensed disposal receipts cover {v} kg of hazardous waste", 236, "kg"),
        presence="A licensed vendor collects hazardous waste from the property",
        negative="Chemical waste is poured into drains and batteries enter general waste",
        adverse="The hotel claims safe disposal, but expired chemicals were dumped behind the service yard",
        near="Cleaning chemicals are stored in a locked cupboard",
        vague="Our responsible hotel always disposes of waste safely",
        secondary=("waste_segregation", "after hazardous items are separated at source"),
        mixed="but hazardous waste is mixed with ordinary rubbish",
        borderline="One battery collection box sits in the engineering office",
        dated=("Disposal receipt dated 2026-11-18 confirms authorised handling of {v}% of hazardous waste", 100, "percent")),
    "local_sourcing": dict(category="sourcing", label="Local sourcing",
        clear=["Vegetables, milk and spices are bought from farmers near the property", "Regional artisans supply baskets, textiles and room amenities"],
        para=["The kitchen purchases fish from the harbour cooperative each morning", "Nearby growers provide herbs, fruit and eggs for the restaurant"],
        measured=("Local suppliers provided {v}% of food purchases by value", 79, "percent"),
        absolute=("The hotel bought produce from {v} suppliers within the district", 46, "suppliers"),
        presence="Local farmers supply vegetables to the kitchen",
        negative="Almost all food and amenities are imported from distant suppliers",
        adverse="The menu claims local produce, but invoices show nearly everything came from overseas distributors",
        near="The restaurant serves regional dishes",
        vague="Our local-loving hotel supports everyone around us",
        secondary=("seasonal_menu", "and menus follow nearby harvests"),
        mixed="but the menu ignores seasonal availability",
        borderline="One nearby farm supplies herbs for the cafe",
        dated=("Supplier invoice dated 2026-11-23 shows local sourcing at {v}% of purchases", 82, "percent")),
    "certified_products": dict(category="sourcing", label="Certified / responsible products",
        clear=["Breakfast beverages and sugar are bought under an audited fair-trade scheme", "Timber and paper products come from certified responsible forestry"],
        para=["Seafood purchasing follows a certified sustainable fisheries standard", "Cleaning chemicals carry an independent eco-label"],
        measured=("Certified products represented {v}% of relevant procurement spend", 74, "percent"),
        absolute=("Certification records cover {v} suppliers used by the hotel", 128, "suppliers"),
        presence="Fair-trade coffee is served in the restaurant",
        negative="No certified or responsibly sourced products are purchased",
        adverse="The hotel claims certified seafood, but supplier records show uncertified imports",
        near="The gift shop sells branded coffee packets",
        vague="Our responsible hotel buys only the best green products",
        secondary=("supplier_policy", "under a documented ethical procurement code"),
        mixed="but suppliers face no ethical procurement requirements",
        borderline="One certified tea brand is stocked in the cafe",
        dated=("Procurement audit dated 2026-11-17 verified certified products at {v}% of spend", 77, "percent")),
    "seasonal_menu": dict(category="sourcing", label="Seasonal menu",
        clear=["Menus change with fruit and vegetables currently harvested nearby", "The chef designs specials around monsoon and winter produce"],
        para=["Out-of-season imported berries were removed from breakfast menus", "Daily specials use vegetables abundant at the local market"],
        measured=("Seasonal ingredients made up {v}% of menu items this quarter", 68, "percent"),
        absolute=("The kitchen used {v} kg of seasonal produce during the harvest festival", 640, "kg"),
        presence="A seasonal specials board is updated by the chef",
        negative="The same imported menu is served throughout the year",
        adverse="The restaurant claims seasonal menus, but every dish uses frozen imported produce year-round",
        near="The menu includes mango desserts",
        vague="Our fresh green kitchen celebrates every season",
        secondary=("local_sourcing", "using produce from nearby farms"),
        mixed="but ingredients are flown in from distant suppliers",
        borderline="One mango drink appears during summer",
        dated=("Menu audit dated 2026-11-10 found seasonal ingredients in {v}% of dishes", 71, "percent")),
    "supplier_policy": dict(category="sourcing", label="Supplier policy",
        clear=["Vendors must disclose origin, labour practices and packaging before approval", "The procurement code requires suppliers to reduce plastic and pay workers fairly"],
        para=["Supplier contracts include environmental and human-rights clauses", "Purchasing reviews vendor compliance before renewing annual contracts"],
        measured=("Suppliers representing {v}% of spend signed the ethical procurement code", 84, "percent"),
        absolute=("The policy review assessed {v} active suppliers this year", 73, "suppliers"),
        presence="An ethical supplier code is included in purchase contracts",
        negative="There is no supplier policy and vendors are chosen only by lowest price",
        adverse="The hotel claims an ethical supplier code, but no vendor has signed or been assessed against it",
        near="Purchase orders require manager approval",
        vague="Our caring hotel works only with good suppliers",
        secondary=("certified_products", "and certified goods are preferred in tenders"),
        mixed="but certified products are never purchased",
        borderline="A draft supplier code exists but is not used in contracts",
        dated=("Procurement audit dated 2026-11-13 found {v}% of spend covered by the supplier policy", 88, "percent")),
    "local_employment": dict(category="community", label="Local employment",
        clear=["Most employees were hired from villages surrounding the property", "Management trainees are recruited from the district hospitality institute"],
        para=["Nearby residents hold roles in housekeeping, kitchens and guest relations", "The hotel runs apprenticeships for young people from local families"],
        measured=("Local residents hold {v}% of full-time positions", 81, "percent"),
        absolute=("The property employs {v} staff from nearby communities", 96, "employees"),
        presence="Local residents work across hotel departments",
        negative="Staff are recruited almost entirely from distant cities",
        adverse="The hotel claims local hiring, but payroll shows nearly all workers were brought from another state",
        near="Employees wear uniforms in regional colours",
        vague="Our community hotel loves local people",
        secondary=("staff_welfare", "with fair contracts and training for those employees"),
        mixed="but local workers receive irregular wages and no training",
        borderline="Two nearby residents work as part-time gardeners",
        dated=("Staff audit dated 2026-11-15 verified local employment at {v}%", 84, "percent")),
    "staff_welfare": dict(category="community", label="Fair wages / staff training",
        clear=["Employees receive written contracts, timely wages and health insurance", "Staff complete safety, service and career-development training each quarter"],
        para=["Housekeeping teams receive protective equipment and scheduled rest days", "Workers can raise grievances through an independent welfare committee"],
        measured=("Staff welfare training reached {v}% of employees this year", 93, "percent"),
        absolute=("The hotel trained {v} employees in safety and service skills", 118, "employees"),
        presence="Employees receive regular skills training",
        negative="Workers face delayed wages, no insurance and no training",
        adverse="The hotel claims fair wages, but payroll records show repeated late and incomplete payments",
        near="Staff celebrate birthdays in the canteen",
        vague="Our happy green hotel treats everyone wonderfully",
        secondary=("management_training", "including sustainability induction for new joiners"),
        mixed="but sustainability is never covered in staff induction",
        borderline="One annual first-aid session is offered to supervisors",
        dated=("HR audit dated 2026-11-12 verified staff training coverage of {v}%", 95, "percent")),
    "community_culture": dict(category="community", label="Community & cultural support",
        clear=["Local artisans sell crafts in the lobby and lead guest workshops", "The hotel funds village clean-ups and traditional music performances"],
        para=["Guests visit a nearby heritage site with community guides", "A share of tour revenue supports restoration of the old temple"],
        measured=("Community and cultural programmes received {v}% of tour revenue", 12, "percent"),
        absolute=("Cultural workshops involved {v} staff and local artisans this season", 34, "staff"),
        presence="Local performers present traditional music for guests",
        negative="The hotel has no community programme and excludes local artisans",
        adverse="The brochure claims cultural support, but performers are unpaid and artisans were removed from the lobby",
        near="Room walls display paintings of local landscapes",
        vague="Our hotel celebrates community and culture in every way",
        secondary=("local_sourcing", "and craft purchases come from nearby makers"),
        mixed="but souvenirs are imported from distant factories",
        borderline="A local dance troupe performed once last year",
        dated=("Community audit dated 2026-11-09 verified cultural programme funding at {v}% of tour revenue", 15, "percent")),
    "sustainability_policy": dict(category="management", label="Sustainability / environmental policy",
        clear=["A board-approved environmental policy assigns owners and annual objectives", "The environmental charter assigns goals for power, water, refuse and local benefit"],
        para=["Management commitments define responsibilities for reducing resource use", "A formal green operations charter is reviewed by department heads"],
        measured=("Policy actions completed reached {v}% of this year's commitments", 76, "percent"),
        absolute=("The policy assigns measurable actions to {v} staff owners", 42, "staff"),
        presence="A written environmental policy is displayed in the back office",
        negative="The hotel has no sustainability or environmental policy",
        adverse="The website claims a formal policy, but no approved document or responsible owner exists",
        near="The manager enjoys spending time in nature",
        vague="Our eco-friendly property cherishes the natural world",
        secondary=("reporting_improvement", "with annual targets and corrective actions"),
        mixed="but progress is never reported or reviewed",
        borderline="An unsigned one-page policy draft sits in a drawer",
        dated=("Certification audit dated 2026-11-06 verified policy completion at {v}%", 79, "percent")),
    "legal_compliance": dict(category="management", label="Legal compliance / licence",
        clear=["Operating, fire, food and environmental licences are current", "Regulatory inspections found the property compliant with applicable law"],
        para=["Consent-to-operate documents were renewed before expiry", "Labour, safety and pollution-control approvals are maintained in a compliance register"],
        measured=("Required licences verified as current reached {v}%", 100, "percent"),
        absolute=("Permit renewals completed before expiry reached {v}%", 100, "percent"),
        presence="A valid operating licence is displayed at reception",
        negative="The operating licence expired and environmental consent was never obtained",
        adverse="The hotel claims full compliance, but its environmental consent expired two years ago",
        near="Reception keeps a framed business registration certificate",
        vague="Our lawful green hotel follows every rule",
        secondary=("sustainability_policy", "within a board-approved environmental policy"),
        mixed="but there is no environmental policy or accountable owner",
        borderline="A trade licence is current, although environmental consent is pending",
        dated=("Licence audit dated 2026-11-05 verified {v}% of required approvals as current", 100, "percent")),
    "management_training": dict(category="management", label="Staff sustainability training",
        clear=["All departments complete annual energy, water and waste training", "New employees receive sustainability induction before starting work"],
        para=["Housekeeping supervisors coach teams on chemical safety and resource saving", "Managers attend responsible-tourism workshops each quarter"],
        measured=("Sustainability training reached {v}% of hotel staff", 94, "percent"),
        absolute=("The programme trained {v} employees in environmental practices", 126, "employees"),
        presence="Sustainability topics are included in staff induction",
        negative="Employees receive no environmental or sustainability training",
        adverse="The hotel claims staff training, but attendance records show no sessions were held",
        near="Staff attend a monthly service-quality briefing",
        vague="Our aware green team knows how to protect nature",
        secondary=("staff_welfare", "alongside fair contracts and welfare support"),
        mixed="but wages are delayed and welfare support is absent",
        borderline="One manager attended an external sustainability webinar",
        dated=("Training audit dated 2026-11-11 verified sustainability training for {v}% of staff", 96, "percent")),
    "guest_engagement": dict(category="management", label="Guest engagement",
        clear=["Guests are invited to reuse linen, refill bottles and join beach clean-ups", "Room cards explain water saving and responsible wildlife viewing"],
        para=["Visitors receive a guide to local culture and low-impact activities", "A lobby display shows guests how their choices reduce waste"],
        measured=("Guest participation in sustainability activities reached {v}%", 57, "percent"),
        absolute=("Guest clean-up activities collected {v} kg of litter this season", 214, "kg"),
        presence="Guests receive information about towel reuse",
        negative="Guests receive no sustainability information or participation options",
        adverse="The hotel claims guest engagement, but no cards, activities or refill information exist",
        near="Guests can leave reviews at checkout",
        vague="Our guests love nature and our green hotel",
        secondary=("plastic_reduction", "through refill stations that replace disposable bottles"),
        mixed="but disposable plastic bottles remain in every room",
        borderline="A small sign near the lift mentions saving water",
        dated=("Guest survey dated 2026-11-14 measured sustainability participation at {v}%", 61, "percent")),
    "reporting_improvement": dict(category="management", label="Reporting & improvement plan",
        clear=["Annual sustainability reporting compares targets, results and corrective actions", "Quarterly reviews assign owners for missed energy and waste goals"],
        para=["A public progress summary shows baselines and next-year improvements", "Management tracks corrective actions after every internal audit"],
        measured=("Improvement-plan actions completed reached {v}% this year", 72, "percent"),
        absolute=("Corrective actions closed after review reached {v}%", 82, "percent"),
        presence="A sustainability improvement plan is reviewed by management",
        negative="No sustainability report, targets or improvement review exists",
        adverse="The hotel claims annual reporting, but no report or target review has been produced",
        near="Finance prepares a monthly occupancy report",
        vague="We continuously improve because we are truly sustainable",
        secondary=("sustainability_policy", "under a formal environmental policy"),
        mixed="but no formal environmental policy exists",
        borderline="A spreadsheet lists goals, although nobody reviews progress",
        dated=("Management audit dated 2026-11-07 verified improvement actions completed at {v}%", 75, "percent")),
}

CATEGORY_FILES = {
    "energy": "Utility Invoice.pdf",
    "water": "Water Utility Statement.pdf",
    "waste": "Waste Vendor Receipt.pdf",
    "sourcing": "Supplier Invoice.pdf",
    "community": "Community Staff Audit Report.pdf",
    "management": "Certification Audit Report.pdf",
}
SOURCE_FILES = {
    "independent": "Independent Sustainability Audit Report.pdf",
    "hotel_record": "Operations Log Record.pdf",
    "self_declared": "Environmental Policy.docx",
    "unknown": "Marketing Brochure.pdf",
}


def ocr_noise(text: str) -> str:
    replacements = [
        ("rn", "m"), ("cl", "d"), ("li", "1i"), ("o", "0"),
        ("sustainability", "sustainabi1ity"), ("electricity", "e1ectricity"),
        ("water", "watar"), ("waste", "wasta"), ("local", "loca1"),
        ("training", "trainlng"), ("policy", "po1icy"),
    ]
    out = text
    changed = 0
    for old, new in replacements:
        if old in out.lower() and changed < 3:
            idx = out.lower().find(old)
            out = out[:idx] + new + out[idx + len(old):]
            changed += 1
    if changed == 0:
        out = out.replace("e", "a", 2)
    return out


def record(indicator, spec, number, case_type, text, source_type, entailment,
           routing, expected=None, value=None, unit=None, by_indicator=None):
    if expected is None:
        expected = [indicator]
    return {
        "id": f"claim-{indicator}-{number:02d}",
        "primary_indicator": indicator,
        "category": spec["category"],
        "text": text.rstrip(".") + ".",
        "file_name": CATEGORY_FILES[spec["category"]] if source_type == "third_party" else SOURCE_FILES[source_type],
        "source_type": source_type,
        "expected_indicators": expected,
        "expected_entailment": entailment,
        "expected_entailment_by_indicator": by_indicator or {i: entailment for i in expected},
        "expected_routing": routing,
        "expected_measurable_value": value,
        "expected_unit": unit,
        "case_type": case_type,
        "group_id": f"{indicator}:{case_type}",
    }


def build_claims():
    rows = []
    for indicator, spec in SPECS.items():
        measured_text, measured_value, measured_unit = spec["measured"]
        absolute_text, absolute_value, absolute_unit = spec["absolute"]
        dated_text, dated_value, dated_unit = spec["dated"]
        secondary, secondary_clause = spec["secondary"]
        rows.extend([
            record(indicator, spec, 1, "clear_positive", spec["clear"][0], "independent", "entailment", None),
            record(indicator, spec, 2, "clear_positive", spec["clear"][1], "third_party", "entailment", None),
            record(indicator, spec, 3, "paraphrase", spec["para"][0], "independent", "entailment", None),
            record(indicator, spec, 4, "paraphrase", spec["para"][1], "third_party", "entailment", None),
            record(indicator, spec, 5, "measured", measured_text.format(v=measured_value), "third_party", "entailment", "auto_accept_candidate", value=measured_value, unit=measured_unit),
            record(indicator, spec, 6, "measured_absolute", absolute_text.format(v=absolute_value), "independent", "entailment", "auto_accept_candidate", value=absolute_value, unit=absolute_unit),
            record(indicator, spec, 7, "presence_self_declared", spec["presence"], "self_declared", "entailment", "auditor_review"),
            record(indicator, spec, 8, "presence_hotel_record", "Operations log confirms: " + spec["presence"][0].lower() + spec["presence"][1:], "hotel_record", "entailment", "auditor_review"),
            record(indicator, spec, 9, "negative", spec["negative"], "independent", "contradiction", "auditor_review"),
            record(indicator, spec, 10, "negative", "Vendor inspection found that " + spec["negative"][0].lower() + spec["negative"][1:], "third_party", "contradiction", "auditor_review"),
            record(indicator, spec, 11, "contradiction", spec["adverse"], "independent", "contradiction", "auditor_review"),
            record(indicator, spec, 12, "contradiction", "Guest feedback audit reports: " + spec["adverse"][0].lower() + spec["adverse"][1:], "independent", "contradiction", "auditor_review"),
            record(indicator, spec, 13, "vague", spec["vague"], "unknown", "neutral", "insufficient_evidence", expected=[]),
            record(indicator, spec, 14, "hard_near_miss", spec["near"], "third_party", "neutral", None, expected=[]),
            record(indicator, spec, 15, "ocr_noise_measured", ocr_noise(measured_text.format(v=measured_value + 3)), "third_party", "entailment", None, value=measured_value + 3, unit=measured_unit),
            record(indicator, spec, 16, "ocr_noise_paraphrase", ocr_noise(spec["para"][0]), "independent", "entailment", None),
            record(indicator, spec, 17, "multi_label", spec["clear"][0] + ", " + secondary_clause, "independent", "entailment", None,
                   expected=[indicator, secondary], by_indicator={indicator: "entailment", secondary: "entailment"}),
            record(indicator, spec, 18, "multi_label_mixed", spec["presence"] + ", " + spec["mixed"], "independent", "entailment", "auditor_review",
                   expected=[indicator, secondary], by_indicator={indicator: "entailment", secondary: "contradiction"}),
            record(indicator, spec, 19, "borderline_presence", spec["borderline"], "third_party", "entailment", None),
            record(indicator, spec, 20, "dated_measured", dated_text.format(v=dated_value), "third_party", "entailment", "auto_accept_candidate", value=dated_value, unit=dated_unit),
        ])
    return rows


def doc(file_name, text, organization="Azure Mornings", document_type="evidence",
        dates=None, hash_text=None):
    return {
        "file_name": file_name,
        "file_type": "pdf",
        "status": "PROCESSED",
        "extracted_text": text,
        "structured_data": {
            "organization": organization,
            "document_type": document_type,
            "title": file_name.rsplit(".", 1)[0],
            "dates": dates or ["2026-11-20"],
            "measurements": [],
            "key_commitments": [],
            "key_excerpts": [],
        },
        "document_hash": hashlib.sha256((hash_text or text).encode()).hexdigest(),
        "uploaded_at": "2026-11-25T00:00:00.000Z",
    }


FULL_DOCS = [
    ("Solar Electricity Invoice.pdf", "Azure Mornings solar invoice. Rooftop panels supplied 64% of electricity. Electricity consumption was 42100 kWh. LED retrofits reduced lighting demand by 33%. Energy dashboards cover 89% of load. Electric shuttles completed 72% of guest transfers."),
    ("Water Utility Statement.pdf", "Azure Mornings water utility statement. Water consumption was 372 kilolitres. Recycled wastewater met 54% of non-potable demand. Rainwater harvesting supplied 46% of irrigation demand. Efficient fixtures reduced water demand by 30%. Water monitoring covers 88% of demand."),
    ("Waste Vendor Receipt.pdf", "Azure Mornings waste vendor receipt. Waste segregation reached 89%. Recycling and composting diverted 79% of waste. Single-use plastic fell by 91%. Food-waste measures cut discarded food by 61%. Authorised contractors handled 100% of hazardous waste."),
    ("Supplier Invoice.pdf", "Azure Mornings supplier invoice. Local suppliers provided 80% of food purchases. Certified products represented 75% of procurement spend. Seasonal ingredients made up 69% of menu items. Suppliers representing 86% of spend signed the ethical procurement code."),
    ("Community Staff Audit Report.pdf", "Azure Mornings independent community audit. Local residents hold 83% of full-time positions. Staff welfare training reached 94% of employees. Local artisans lead cultural workshops and community programmes receive 13% of tour revenue."),
    ("Certification Audit Report.pdf", "Azure Mornings certification audit. A board-approved environmental policy assigns annual objectives. Required licences verified as current reached 100%. Sustainability training reached 95% of staff. Guest participation in sustainability activities reached 58%. Improvement-plan actions completed reached 74%. Certificate valid until 2027-11-30."),
]
ALL_INDICATORS = list(SPECS)
ENERGY = ["renewable_energy", "energy_consumption", "energy_efficiency", "energy_monitoring", "low_carbon_transport"]
WATER = ["water_consumption", "water_recycling", "rainwater_harvesting", "water_efficiency", "water_monitoring"]
WASTE = ["waste_segregation", "recycling_composting", "plastic_reduction", "food_waste", "safe_waste_disposal"]
SOURCING = ["local_sourcing", "certified_products", "seasonal_menu", "supplier_policy"]
COMMUNITY = ["local_employment", "staff_welfare", "community_culture"]
MANAGEMENT = ["sustainability_policy", "legal_compliance", "management_training", "guest_engagement", "reporting_improvement"]


def case(number, case_type, documents, expected_claims, expected_flags, levels,
         ranges, hotel="Azure Mornings"):
    return {
        "id": f"document-{number:02d}",
        "case_type": case_type,
        "hotel_name": hotel,
        "now": "2026-12-01T00:00:00.000Z",
        "documents": documents,
        "other_hotel_document_hashes": [],
        "expected_claims": expected_claims,
        "expected_flags": expected_flags,
        "expected_level_band": levels,
        "expected_score_ranges": ranges,
        "group_id": f"document:{case_type}:{number}",
    }


def build_documents():
    cases = []
    n = 1
    # 10 good / average cases.
    for i in range(5):
        docs = [doc(name, text.replace("64%", f"{58+i}%").replace("42100", str(39000+i*1700)))
                for name, text in FULL_DOCS]
        cases.append(case(n, "good_full", docs, ALL_INDICATORS, [],
                          ["Silver", "Gold"],
                          {"performance": [65, 92], "trust": [70, 96], "coverage": [100, 100], "index": [68, 92]})); n += 1
    partial_sets = [(ENERGY+WATER+WASTE, FULL_DOCS[:3]), (ENERGY+WATER, FULL_DOCS[:2]),
                    (WASTE+SOURCING+COMMUNITY, [FULL_DOCS[2], FULL_DOCS[3], FULL_DOCS[4]]),
                    (ENERGY+SOURCING+MANAGEMENT, [FULL_DOCS[0], FULL_DOCS[3], FULL_DOCS[5]]),
                    (WATER+COMMUNITY+MANAGEMENT, [FULL_DOCS[1], FULL_DOCS[4], FULL_DOCS[5]])]
    for claims, docs in partial_sets:
        cases.append(case(n, "average_partial", [doc(a, b) for a, b in docs], claims,
                          ["MISSING_CATEGORY_EVIDENCE"], ["Incomplete", "Provisional", "Bronze"],
                          {"performance": [15, 65], "trust": [25, 85], "coverage": [25, 75], "index": [20, 70]})); n += 1
    # 8 vague.
    vague_texts = [
        "Our eco-friendly property cherishes the natural world.",
        "Our truly sustainable property loves the planet and follows best green practices.",
        "A nature friendly stay with wonderful green practices for every guest.",
        "We protect Mother Nature and always do our best for the environment.",
        "The best green hotel experience, naturally responsible and caring.",
        "Our environmentally friendly team believes in a greener tomorrow.",
        "Sustainable luxury, green values and love for nature in every corner.",
        "We are a green hotel with best practices for planet and people.",
    ]
    for text in vague_texts:
        cases.append(case(n, "vague", [doc("Marketing Brochure.pdf", "Azure Mornings brochure. " + text,
                                           document_type="marketing brochure")],
                          ["sustainability_policy"],
                          ["VAGUE_CLAIM", "LOW_AI_CONFIDENCE", "MISSING_CATEGORY_EVIDENCE"],
                          ["Incomplete", "Provisional"],
                          {"performance": [0, 5], "trust": [0, 55], "coverage": [0, 10], "index": [0, 20]})); n += 1
    # 8 expired.
    for i in range(8):
        text = (f"Azure Mornings sustainability certificate {i+1}. A board-approved environmental policy assigns objectives. "
                f"Required licences verified as current reached 100%. Sustainability training reached {88+i}% of staff. "
                "Certificate valid until 2023-12-31.")
        cases.append(case(n, "expired", [doc("Sustainability Certificate.pdf", text,
                                             document_type="certificate", dates=["2023-12-31"])],
                          ["sustainability_policy", "legal_compliance", "management_training"],
                          ["EXPIRED_EVIDENCE", "MISSING_CATEGORY_EVIDENCE"],
                          ["Incomplete", "Provisional"],
                          {"performance": [0, 8], "trust": [0, 60], "coverage": [0, 15], "index": [0, 25]})); n += 1
    # 8 duplicate.
    for i in range(8):
        name, text = FULL_DOCS[i % len(FULL_DOCS)]
        claims = [ENERGY, WATER, WASTE, SOURCING, COMMUNITY, MANAGEMENT][i % 6]
        d = doc(name, text, hash_text=f"duplicate-{i}")
        cases.append(case(n, "duplicate", [d, dict(d)], claims,
                          ["DUPLICATE_DOCUMENT", "MISSING_CATEGORY_EVIDENCE"],
                          ["Incomplete", "Provisional", "Bronze"],
                          {"performance": [0, 30], "trust": [0, 75], "coverage": [5, 30], "index": [0, 45]})); n += 1
    # 8 wrong hotel.
    for i in range(8):
        name, text = FULL_DOCS[i % len(FULL_DOCS)]
        claims = [ENERGY, WATER, WASTE, SOURCING, COMMUNITY, MANAGEMENT][i % 6]
        wrong = text.replace("Azure Mornings", "Coral Bay Resort")
        cases.append(case(n, "wrong_hotel", [doc(name, wrong, organization="Coral Bay Resort")], claims,
                          ["HOTEL_NAME_MISMATCH", "MISSING_CATEGORY_EVIDENCE"],
                          ["Incomplete", "Provisional", "Bronze"],
                          {"performance": [0, 30], "trust": [0, 75], "coverage": [5, 30], "index": [0, 45]})); n += 1
    # 8 contradictory.
    contradictions = [
        ("Guest Feedback Audit Report.pdf", "Azure Mornings audit. The hotel claims plastic-free rooms, but single-use plastic bottles are provided in every room. No waste is segregated; kitchen, plastic and glass waste go into one container.", ["plastic_reduction", "waste_segregation"]),
        ("Waste Audit Report.pdf", "Azure Mornings waste audit. The hotel does not recycle glass, metal or paper and mixes all waste together. Edible buffet food is thrown away every night.", ["recycling_composting", "food_waste"]),
        ("Inspection Audit Report.pdf", "Azure Mornings inspection. Untreated sewage is discharged directly into the stream. Rain runs off the roof into drains and is not captured.", ["water_recycling", "rainwater_harvesting"]),
        ("Energy Audit Report.pdf", "Azure Mornings energy audit. Every unit consumed came from diesel generators and the grid. Nobody records electricity use and there are no meter readings.", ["renewable_energy", "energy_consumption"]),
        ("Staff Audit Report.pdf", "Azure Mornings staff audit. Payroll shows repeated late and incomplete wage payments. Staff are recruited almost entirely from distant cities.", ["staff_welfare", "local_employment"]),
        ("Supplier Audit Report.pdf", "Azure Mornings supplier audit. Invoices show nearly all produce came from overseas distributors. No vendor has signed the ethical supplier code.", ["local_sourcing", "supplier_policy"]),
        ("Compliance Audit Report.pdf", "Azure Mornings compliance audit. The environmental consent expired two years ago. No sustainability report or target review has been produced.", ["legal_compliance", "reporting_improvement"]),
        ("Housekeeping Audit Report.pdf", "Azure Mornings housekeeping audit. High-flow showers are used and towels are replaced after every use. Guests receive no sustainability information.", ["water_efficiency", "guest_engagement"]),
    ]
    for name, text, claims in contradictions:
        cases.append(case(n, "contradictory", [doc(name, text, document_type="audit report")], claims,
                          ["AI_CONTRADICTION", "MISSING_CATEGORY_EVIDENCE"],
                          ["Incomplete", "Provisional"],
                          {"performance": [0, 12], "trust": [0, 65], "coverage": [0, 25], "index": [0, 30]})); n += 1
    # 5 missing-category focused cases.
    for i, (claims, docs) in enumerate([(ENERGY, [FULL_DOCS[0]]), (WATER, [FULL_DOCS[1]]),
                                        (WASTE, [FULL_DOCS[2]]), (SOURCING, [FULL_DOCS[3]]),
                                        (COMMUNITY, [FULL_DOCS[4]])]):
        cases.append(case(n, "missing_categories", [doc(a, b) for a, b in docs], claims,
                          ["MISSING_CATEGORY_EVIDENCE"], ["Incomplete", "Provisional"],
                          {"performance": [3, 30], "trust": [15, 80], "coverage": [5, 30], "index": [10, 50]})); n += 1
    # 5 table/scanned/anomaly cases.
    table_cases = [
        ("Scanned Utility Statement.pdf", "Azure Mornings scanned utility statement. Renewable energy | 61% | Solar generation. Electricity consumption | 43800 kWh. Water consumption | 381 kilolitres. Water recycling | 53%.", ["renewable_energy", "energy_consumption", "water_consumption", "water_recycling"], ["MISSING_CATEGORY_EVIDENCE"]),
        ("Scanned Waste Receipt.pdf", "Azure Mornings scanned waste receipt. Waste segregation | 88%. Recycling composting | 80%. Plastic reduction | 90%. Food waste reduction | 59%.", WASTE[:4], ["MISSING_CATEGORY_EVIDENCE"]),
        ("OCR Supplier Invoice.pdf", "Azure Mornings supp1ier invoice. Loca1 sourcing was 81% of purchases. Certified products were 76%. Seasona1 menu items were 67%.", SOURCING[:3], ["MISSING_CATEGORY_EVIDENCE"]),
        ("Anomaly Utility Invoice.pdf", "Azure Mornings utility invoice. Renewable energy supplied 140% of electricity. Electricity consumption was 41000 kWh. Energy dashboards cover 87% of load.", ["renewable_energy", "energy_consumption", "energy_monitoring"], ["ANOMALY_REVIEW", "MISSING_CATEGORY_EVIDENCE"]),
        ("Anomaly Water Statement.pdf", "Azure Mornings water statement. Water recycling reached 125%. Water consumption was 390 kilolitres. Rainwater harvesting supplied 45% of irrigation demand.", ["water_recycling", "water_consumption", "rainwater_harvesting"], ["ANOMALY_REVIEW", "MISSING_CATEGORY_EVIDENCE"]),
    ]
    for name, text, claims, flags in table_cases:
        cases.append(case(n, "table_scanned_anomaly", [doc(name, text)], claims, flags,
                          ["Incomplete", "Provisional", "Bronze"],
                          {"performance": [0, 35], "trust": [0, 85], "coverage": [5, 40], "index": [0, 55]})); n += 1
    assert len(cases) == 60, len(cases)
    return cases


def main():
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    claims = build_claims()
    documents = build_documents()
    CLAIM_PATH.write_text(json.dumps({
        "version": "greentrust-ai-evaluation-v1",
        "kind": "held_out_claim_evaluation",
        "warning": "Curated/synthetic held-out evaluation data; not real hotel documents and not training data.",
        "examples": claims,
    }, indent=2) + "\n", encoding="utf-8")
    DOCUMENT_PATH.write_text(json.dumps({
        "version": "greentrust-ai-evaluation-v1",
        "kind": "held_out_document_evaluation",
        "warning": "Curated/synthetic document cases; expected score ranges and level bands are intentionally used where exact trust/performance would be brittle.",
        "cases": documents,
    }, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {len(claims)} claim examples to {CLAIM_PATH}")
    print(f"Wrote {len(documents)} document cases to {DOCUMENT_PATH}")


if __name__ == "__main__":
    main()

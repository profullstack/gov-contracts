// Shapes copied from the live sources (2026-12-02), trimmed. No tracking links.
const future = (days) => new Date(Date.now() + days * 86400_000);
const us = (d) => `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;

export const DIGEST = `can we create a plugin ... forwarded

---------- Forwarded message ---------
From: Bid Digest <digest@example.com>
Subject: Weekly Lead Digest

[image: Buyer location]

* Los Angeles County, CA *

O2723089,556-27031- Software - Maintenance - Nutanix

* Due Date: *${us(future(7))}

* Regional/National Edition Users Notified: *Nov 27 2026

[image: Buyer location]

* State of California *

Rfi 26-209: Firearms Information Technology Systems Modernization (Fitsm) -
Solutions Integrator

* Due Date: *${us(future(37))}

* Regional/National Edition Users Notified: *Nov 24 2026

* Redwood City, CA *

Permit Management System Replacement And Crm Software Rfp

* Due Date: *${us(future(44))}

* Yolo County, CA *

Yolo County Probation Case Management System

* Due Date: *${us(future(36))}
`;

export const LA_CSV = `﻿Bid URL,Bid Number,Bid Title,Bid Type,Department,Bid Description,Commodity Code,Commodity Description,Open Date,Closing Date,Contact Name,Contact Phone,Contact Email
https://camisvr.co.la.ca.us/lacobids/BidDetail/BidDetailStart?biddocidi=50631,RFQ-IS-27260296,27-0865 Amazon Gift Cards,Commodity / Service,Internal Services Department,27-0865 Amazon Gift Cards,"=""03743""",GIFTS,11/25/2026,${us(future(3))} 12:00PM,Jessie Kim,323-643-2263,buyer1@example.gov
https://camisvr.co.la.ca.us/lacobids/BidDetail/BidDetailStart?biddocidi=50513,APS-CMS-2728RFP,Adult Protective Services (APS) Case Management System and Related Services,Service,Aging and Disabilities,"The County seeks a SaaS case management system, with data migration, training,
hosting and support.","=""91800""",COMPUTER SOFTWARE,11/20/2026,${us(future(14))} 05:00PM,Pat Lee,213-000-0000,buyer2@example.gov
https://camisvr.co.la.ca.us/lacobids/BidDetail/BidDetailStart?biddocidi=40001,OLD-1,Closed Software Thing,Service,ISD,old,"=""1""",X,01/01/2026,01/02/2026 05:00PM,A,1,a@example.gov
`;

export const SAM_RESULT = (over = {}) => ({
  isCanceled: false,
  isActive: true,
  _id: 'abc123def456',
  title: 'Enterprise Database Vulnerability Scanning Solution',
  type: { code: 'o', value: 'Solicitation' },
  solicitationNumber: '36C10B27Q0001',
  publishDate: new Date().toISOString(),
  responseDate: future(10).toISOString(),
  organizationHierarchy: [{ name: 'VETERANS AFFAIRS, DEPARTMENT OF' }, { name: 'TECHNOLOGY ACQUISITION CENTER' }],
  descriptions: [{ content: '<p>The VA needs a <b>vulnerability scanning</b> software solution &amp; support.</p>' }],
  ...over,
});

-- Reference lists only (stages and defect causes). No orders, workers or history.
insert into production.stages(code,name,position,bucket,weight_pct,is_optional,is_active) values
('design','Design',1,null,0,true,true),
('cutting','Cutting',2,'parts',15,false,true),
('cnc','CNC',3,'parts',10,true,true),
('assembly','Assembly',4,'raw',25,false,true),
('veneering','Veneering',5,'raw',10,true,true),
('sanding','Sanding (old)',6,null,0,true,false),
('painting','Painting',7,'finished',20,false,true),
('upholstery','Upholstery',8,'finished',5,true,true),
('qc','QC (old)',9,'finished',5,true,false),
('packing','Packing',10,'ready',10,false,true);

insert into production.defect_causes(name) values
('Assembly error / gap'),
('CNC error'),
('Customer change'),
('Cutting error (wrong size)'),
('Missing / wrong part'),
('Paint defect (runs / drips / dust)'),
('Wood defect (crack / knot / warp)');

